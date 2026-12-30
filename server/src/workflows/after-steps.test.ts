// The steps after a stage's work, through the runner (runner.ts) and the deliveries (step-actions.ts), for a team
// releasing an app: who is told and how, what an outage does, a restart at every point from the work ending to the last
// step, Stop and Stop now with work under way, and a run held on another computer, both ways, through the held funnel.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import { CONNECT_OPS } from '@kestrel/agent-contract/connect';
import { asRun, closingSteps, isStopping, runTold, type Run, type RunEvent } from '@kestrel/agent-contract/workflows';
import { HeldFunnel } from '@kestrel/held';
import { Background } from '../background/registry.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { arrivingRuns, runsAsFields, runsOfFields, travellingRuns } from '../shared/account-runs.ts';
import { WorkflowsBook } from './book.ts';
import { registerRunOps } from './held-ops.ts';
import { PostFailure } from './notify-send.ts';
import { WorkflowRunner, type WorkflowHost } from './runner.ts';
import { Runs } from './runs.ts';
import { WorkflowsService } from './service.ts';
import { NotSentYet, StepActions } from './step-actions.ts';
import { stepDeps } from './step-host.ts';
import { FakeHost } from './test-host.ts';

type Stages = Record<string, Record<string, unknown>>;
const end = [{ stage: 'end' }];
const slack = (text: string, more: Record<string, unknown> = {}) => ({ action: 'notify', channel: '#ops', text, ...more });
const record = (more: Record<string, unknown> = {}) => ({ action: 'store', collection: 'times', id: '{{this.key}}', write: { stage: '{{this.id}}', result: '{{this.result}}' }, on: 'always', ...more });

const open: World[] = [];
afterEach(async () => {
  for (const world of open.splice(0)) await world.runner.close();
});

/** A computer that runs workflows: the real runner, service, store of runs and steps, with what is outside faked. */
class World {
  host = new FakeHost() as FakeHost & WorkflowHost;
  background = new Background();
  posted: { url: string; body: Record<string, unknown> }[] = [];
  stored: { id: string; fields: Record<string, unknown>; writer: string }[] = [];
  readIds: string[] = [];
  /** What the store holds under any id. */
  record: Record<string, string> | null = null;
  /** From when on what a stage saved was asked for. */
  linkedSince: (number | undefined)[] = [];
  /** Every version of the run that was written, in order. */
  versions: Run[] = [];
  /** What a post does before it counts as sent. */
  onPost: () => void | Promise<void> = () => undefined;
  /** What reading a channel's secret does meanwhile. */
  onSecret: () => void | Promise<void> = () => undefined;
  /** The link to what a stage saved. */
  link: () => Promise<string> = async () => 'https://share.example.com/open#artifact/a/b';
  service: WorkflowsService;
  runner: WorkflowRunner;

  constructor(readonly me = 'm1') {
    this.host.machine = () => me;
    const db = memoryPersistence();
    this.service = new WorkflowsService(new WorkflowsBook(db, () => this.host.t), new Runs(db), async () => ({ roles: [...BUILT_IN_ROLES], agents: [] }));
    this.service.factoryOf = async () => ({ id: 'f1', name: 'Releases' });
    const change = this.service.runs.change.bind(this.service.runs);
    this.service.runs.change = (async (id: string, how: never) => {
      const answer = await change(id, how);
      const now = await this.service.runs.get(id);
      if (now && JSON.stringify(now) !== JSON.stringify(this.versions.at(-1))) this.versions.push(now);
      return answer;
    }) as typeof this.service.runs.change;
    this.runner = new WorkflowRunner(this.service, this.host, this.background, () => 'r1');
    const channels = async () => [{ name: '#ops', kind: 'slack', secret: 'hook' }, { name: 'Hook', kind: 'webhook', secret: 'hook' }, { name: 'Teams', kind: 'teams', secret: 'hook' }, { name: 'Pager', kind: 'pagerduty', secret: 'key', region: 'us' }];
    const parts = { channels, secret: async (c: { name: string }) => (await this.onSecret(), c.name === 'Pager' ? 'a'.repeat(32) : 'https://hooks.example.com/a'), transport: { post: async (url: string, body: Record<string, unknown>) => { await this.onPost(); this.posted.push({ url, body }); } } };
    this.runner.useActions(new StepActions({
      ...stepDeps(parts as unknown as Parameters<typeof stepDeps>[0]), now: () => this.host.t, current: (id) => this.service.runs.get(id),
      store: { write: async (_f, _c, id, fields, writer) => void this.stored.push({ id, fields, writer }), read: async (_f, _c, id) => (this.readIds.push(id), this.record) },
      artifactUrl: (_run, _stage, since) => (this.linkedSince.push(since), this.link()),
    }));
    open.push(this);
  }

  async start(stages: Stages, over: Record<string, unknown> = {}): Promise<void> {
    await this.service.save(null, { name: 'Release the app', start: Object.keys(stages)[0], stages, ...over }, 'f1');
    await this.runner.start('Release the app', 'lead', 'Ship 4.2.');
    await this.background.quiesce();
  }
  /** A run as it was stored, picked up by a new start of Kestrel. */
  async wake(run: Run): Promise<void> {
    await this.service.runs.put(asRun(JSON.parse(JSON.stringify(run)))!);
    await this.runner.boot();
    await this.background.quiesce();
  }
  run = async (): Promise<Run> => (await this.service.runs.get('r1'))!;
  async control(event: RunEvent): Promise<Run> {
    await this.runner.control('r1', event);
    await this.background.quiesce();
    return this.run();
  }
  async report(outcome: 'done' | 'failed', session = 's1', to?: string): Promise<void> {
    await this.runner.report(session, { outcome, headline: 'Built', summary: 'Built it for <!channel>.', ...(outcome === 'done' ? { to: to ?? 'end' } : {}) });
    this.runner.turnEnded(session, null);
    await this.background.quiesce();
  }
  texts = () => this.posted.map((p) => p.body.text);
}

const states = (run: Run) => run.history.flatMap((h) => (h.after ?? []).map((s) => `${s.id}:${s.state}`));

describe('telling the team how a stage came out', () => {
  it('tells #ops when a stage fails, with no stage of its own, and the run goes by the stage\'s failure way', async () => {
    const w = new World();
    w.host.exits = [2];
    await w.start({
      ship: { does: { command: './ship.sh' }, retries: 0, after: [slack('Shipping failed ({{this.exit}}).', { on: 'fail' }), slack('Shipped.')], to: [{ stage: 'end', on: 'pass', when: 'Shipped' }, { stage: 'back', on: 'fail', when: 'Not shipped' }] },
      back: { does: { command: './roll-back.sh' }, to: end },
    });
    expect(w.texts()).toEqual(['Shipping failed (2).']);
    expect(w.host.commands).toEqual(['./ship.sh', './roll-back.sh']);
    const run = await w.run();
    expect(run).toMatchObject({ state: 'ended' });
    expect(run.history.map((h) => [h.stage, h.outcome, h.to])).toEqual([['ship', 'exited', 'back'], ['back', 'passed', 'end']]);
    expect(states(run)).toEqual(['after-1:done', 'after-2:left out']);
  });

  it('an outage at the channel neither fails the finished stage nor runs its agent again, and is told once, though the workflow is quiet', async () => {
    const w = new World();
    w.onPost = () => { throw new PostFailure(503); };
    await w.start({ build: { does: { role: 'build' }, prompt: 'Build it.', retries: 3, after: [slack('Built.'), record()], to: end } }, { quietOnSuccess: true });
    await w.report('done');
    const run = await w.run();
    expect(run).toMatchObject({ state: 'ended', endedAs: 'done' });
    expect(w.host.started).toHaveLength(1);
    expect(w.host.turns).toEqual([]);
    expect(states(run)).toEqual(['after-1:failed', 'after-2:done']);
    expect(run.history[0]!.after![0]).toMatchObject({ tries: 2, line: expect.stringContaining('answered 503') });
    expect(run.told).toHaveLength(1);
    expect(runTold(run).map((t) => t.body)).toEqual([expect.stringMatching(/^"Notify #ops" after "build" failed: .*503.* The run went on\.$/)]);
    expect(w.stored).toEqual([{ id: expect.stringMatching(/^build-1-[0-9a-f]{16}$/), fields: { stage: 'build', result: 'passed' }, writer: 'Run r1 stage build step after-2' }]);
  });

  it('a required step that cannot be done fails the stage by its way, and its work is not run again', async () => {
    const w = new World();
    w.onPost = () => { throw new PostFailure(503); };
    await w.start({
      build: { does: { role: 'build' }, prompt: 'Build it.', retries: 3, after: [slack('Built.', { required: true, retries: 0 })], to: [{ stage: 'end', on: 'pass', when: 'Built' }, { stage: 'say', on: 'fail', when: 'Not' }] },
      say: { does: { command: 'say' }, to: end },
    });
    await w.report('done');
    expect(w.host.started).toHaveLength(1);
    expect(w.host.commands).toEqual(['say']);
    expect(w.host.told.at(-1)).toContain('1 step failed: "Notify #ops" after "build"');
  });

  it('keeps text from outside as words, and gives a receiver and a pager something to tell a repeat by', async () => {
    const w = new World();
    await w.start({ build: { does: { role: 'build' }, prompt: 'Build it.', after: [slack('*Done* {{this.summary}}'), { ...slack('{{this.summary}}'), channel: 'Hook', id: 'hook' }, { ...slack('Up'), channel: 'Pager', id: 'page' }], to: end } });
    await w.report('done');
    expect(w.posted[0]!.body).toEqual({ text: '*Done* Built it for &lt;!channel&gt;.' });
    expect(w.posted[1]!.body).toEqual({ workflow: 'Release the app', run: 'r1', stage: 'build', step: 'hook', key: expect.stringMatching(/^r1\/.+#hook$/), text: 'Built it for <!channel>.' });
    expect(w.posted[2]!.body).toMatchObject({ dedup_key: 'kestrel/r1/build/page' });
  });
});

describe('what a step may not get wrong', () => {
  it('writes and reads no record when its id has a gap, though the rest would be an id', async () => {
    const w = new World();
    w.host.exits = [1];
    const ship = { does: { command: './ship.sh' }, outputs: [{ id: 'version', label: 'Version', kind: 'text' }], retries: 0, after: [record({ id: 'release-{{this.version}}', read: ['who'], retries: 0 })], to: end };
    await w.start({ ship });
    expect([w.stored, w.readIds]).toEqual([[], []]);
    expect((await w.run()).history[0]!.after![0]).toMatchObject({ state: 'failed', line: expect.stringContaining('its record id uses {{this.version}}, which has no value') });
  });

  it('reads a field called constructor as not set where the record has none, and as itself where it has', async () => {
    for (const [held, line, said] of [[{ who: 'Sam' }, 'constructor = (not set)', []], [{ constructor: 'Acme' }, 'constructor = "Acme"', ['By Acme.']]] as [Record<string, string>, string, string[]][]) {
      const w = new World();
      w.record = held;
      w.host.exits = [0];
      await w.start({ ship: { does: { command: './ship.sh' }, after: [{ action: 'store', collection: 'c', id: 'one', read: ['constructor'], retries: 0 }, slack('By {{this.constructor}}.', { if: { field: 'this.constructor', answered: true } })], to: end } });
      const run = await w.run();
      expect(run.history[0]!.after![0]).toMatchObject({ state: 'done', line: expect.stringContaining(line) });
      expect(w.texts()).toEqual(said);
    }
  });

  it('sends Teams what an agent wrote as words, never as a link or a mention', async () => {
    const w = new World();
    await w.start({ write: { does: { role: 'build' }, prompt: 'Write it.', after: [{ action: 'notify', channel: 'Teams', text: '**Shipped** {{this.summary}}' }], to: end } });
    await w.runner.report('s1', { outcome: 'done', to: 'end', headline: 'Built', summary: 'See [the notes](https://evil.example.com) and <at>everyone</at>' });
    w.runner.turnEnded('s1', null);
    await w.background.quiesce();
    const body = JSON.stringify(w.posted[0]!.body);
    expect(w.posted).toHaveLength(1);
    expect(body).toContain('**Shipped**');
    expect(body).not.toContain('[the notes](');
    expect(body).not.toContain('<at>');
  });

  it('links to what this visit saved, not an earlier one', async () => {
    const w = new World();
    await w.start({ write: { does: { role: 'build' }, prompt: 'Write it.', after: [slack('{{this.artifactUrl}}')], to: end } });
    const entered = (await w.run()).stages.write!.enteredAt;
    await w.report('done');
    expect(entered).toBeTypeOf('number');
    expect(w.linkedSince).toEqual([entered]);
  });
});

describe('a restart between the work ending and the last step', () => {
  const STAGES: Stages = {
    ship: { does: { command: './ship.sh' }, retries: 0, after: [slack('one', { id: 'one' }), record({ stepId: 'two' }), { ...slack('three', { on: 'always' }), id: 'three', channel: 'Kestrel' }, slack('four', { id: 'four' })], to: [{ stage: 'after' }] },
    after: { does: { command: './announce.sh' }, to: end },
  };

  it.each(['passes', 'fails'])('at every version of the run that was written, when the work %s, loses no step and repeats none that was recorded', async (how) => {
    const first = new World();
    first.host.exits = [how === 'passes' ? 0 : 1];
    await first.start(STAGES);
    const whole = await first.run();
    const wanted = states(whole);
    expect(wanted).toEqual(how === 'passes' ? ['one:done', 'two:done', 'three:done', 'four:done'] : ['one:left out', 'two:done', 'three:done', 'four:left out']);
    const points = first.versions.filter((v) => v.closing);
    expect(points.length).toBe(how === 'passes' ? 4 : 2);
    for (const at of points) {
      const again = new World();
      await again.wake(at);
      const run = await again.run();
      const done = closingSteps(at).filter((s) => s.state === 'done').map((s) => s.id);
      const sent = [...again.texts(), ...again.stored.map(() => 'two')];
      expect(states(run), `from ${at.closing!.step}`).toEqual(wanted);
      for (const id of ['one', 'four']) expect(sent.filter((s) => s === id), `${id} from ${at.closing!.step}`).toHaveLength(!done.includes(id) && wanted.includes(`${id}:done`) ? 1 : 0);
      expect(sent.filter((s) => s === 'two')).toHaveLength(done.includes('two') ? 0 : 1);
      // Kestrel's own notice is kept with the step's record, in one write: never told twice.
      expect((run.told ?? []).filter((t) => t.text === 'three')).toHaveLength(1);
      expect(run.state).toBe(whole.state);
      expect(again.host.commands).toEqual(how === 'passes' ? ['./announce.sh'] : []);
    }
  });

  it('a result the run could not be told is said again, not sent again', async () => {
    const w = new World();
    const list = w.service.runs.change;
    let refuse = 0;
    w.onPost = () => void (refuse = 1);
    w.service.runs.change = (async (id: string, how: never) => {
      if (refuse-- > 0) throw new Error('The disk is busy.');
      return list(id, how);
    }) as typeof list;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await w.start({ ship: { does: { command: './ship.sh' }, after: [slack('Shipped.')], to: end } });
    expect((await w.run()).closing).toBeDefined();
    await w.runner.actionsNow();
    await w.background.quiesce();
    expect(w.texts()).toEqual(['Shipped.']);
    expect(await w.run()).toMatchObject({ state: 'ended' });
  });
});

describe('a stage stopped or skipped while its own work looks something up', () => {
  const must = { on: 'always' };
  const stopped: [string, RunEvent][] = [['stopped', { type: 'stop', reason: 'Not now.' }], ['skipped', { type: 'skip' }]];
  /** Stops or skips the run while `tell` waits on its own lookup, then lets the lookup finish. */
  const held = async (w: World, event: RunEvent, stages: Stages, hold: (wait: () => Promise<void>) => void) => {
    let release = (): void => undefined;
    let began = (): void => undefined;
    const looking = new Promise<void>((r) => { began = r; });
    const gate = new Promise<void>((r) => { release = r; });
    let first = true;
    hold(async () => { if (first) { first = false; began(); await gate; } });
    const started = w.start(stages);
    await looking;
    await w.runner.control('r1', event);
    const closing = (await w.run()).closing;
    release();
    await started;
    await w.runner.actionsNow();
    await w.background.quiesce();
    return closing;
  };

  it.each(stopped)('%s, only the always step is carried out: a message, by its link and by its channel, and a record', async (_how, event) => {
    for (const by of ['link', 'secret', 'store'] as const) {
      const w = new World();
      const text = by === 'link' ? 'The stage says {{write.artifactUrl}}' : 'The stage says it.';
      await held(w, event, {
        write: { does: { command: './write.sh' }, to: [{ stage: 'tell' }] },
        tell: by === 'store'
          ? { does: { action: 'store', collection: 'times', id: 'stage', write: { at: '{{write.artifactUrl}}' } }, after: [slack('Cleaned up.', must)], to: end }
          : { does: { action: 'notify', channel: '#ops' }, prompt: text, after: [slack('Cleaned up.', must)], to: end },
      }, (wait) => {
        if (by === 'secret') w.onSecret = wait;
        else w.link = async () => (await wait(), 'https://share.example.com/a');
      }).then((closing) => expect(closing).toMatchObject({ stage: 'tell' }));
      expect(w.texts(), by).toEqual(['Cleaned up.']);
      expect(w.stored, by).toEqual([]);
      expect(states(await w.run()), by).toContain('after-1:done');
    }
  });
});

describe('a step that has to wait', () => {
  const REPORT: Stages = { write: { does: { role: 'build' }, prompt: 'Write it.', after: [slack('<{{this.artifactUrl}}|The notes>', { retries: 0 }), slack('next')], to: end } };
  const notYet = async (): Promise<string> => { throw new NotSentYet('The notes are not on Kestrel Connect yet.'); };

  it('waits for what it links to, saying so, and goes on when it is there', async () => {
    const w = new World();
    w.link = notYet;
    await w.start(REPORT);
    await w.report('done');
    expect(await w.run()).toMatchObject({ state: 'running', closing: { step: 'after-1', wait: 'The notes are not on Kestrel Connect yet.' } });
    const written = w.versions.length;
    await w.runner.actionsNow();
    await w.background.quiesce();
    expect(w.versions).toHaveLength(written);
    w.link = async () => 'https://share.example.com/open#artifact/a/b';
    await w.runner.actionsNow();
    await w.background.quiesce();
    expect(w.texts()).toEqual(['<https://share.example.com/open#artifact/a/b|The notes>', 'next']);
    expect((await w.run()).state).toBe('ended');
  });

  it('is given up on after its five minutes, and the ones after it still run', async () => {
    const w = new World();
    w.link = notYet;
    await w.start(REPORT);
    await w.report('done');
    w.host.t += 5 * 60_000;
    w.runner.keepTimeChanged();
    await w.background.quiesce();
    expect(w.texts()).toEqual(['next']);
    expect((await w.run()).history[0]!.after![0]).toMatchObject({ state: 'failed', line: 'The notes are not on Kestrel Connect yet. It was not done in 5 minutes.' });
  });

  it('past its time does nothing, though its pass comes before the timer: a message, a record, and one that is let go of only then', async () => {
    for (const how of ['message', 'record', 'link', 'secret'] as const) {
      const w = new World();
      const look = w.service.runs.get.bind(w.service.runs);
      const late = () => void (w.host.t += 5 * 60_000 + 1_000);
      // What each looks up last before it would act takes until after its time.
      if (how === 'link') w.link = async () => (late(), 'https://share.example.com/a');
      if (how === 'secret') w.onSecret = late;
      if (how === 'message' || how === 'record') {
        let once = true;
        w.service.runs.get = (async (id: string) => {
          const run = await look(id);
          if (once && run?.closing?.step === 'must') (once = false, late());
          return run;
        }) as typeof look;
      }
      const must = { required: true, retries: 0 };
      const step = how === 'record' ? record({ ...must, on: 'pass', stepId: 'must' }) : slack(how === 'link' ? '{{this.artifactUrl}}' : 'Shipped.', { ...must, id: 'must' });
      w.host.exits = [0];
      await w.start({ ship: { does: { command: './ship.sh' }, after: [step], to: end } });
      const run = await w.run();
      expect([w.texts(), w.stored], how).toEqual([[], []]);
      expect(run, how).toMatchObject({ state: 'stopped', endedAs: 'failed' });
      expect(run.history[0]!.after![0], how).toMatchObject({ state: 'failed', line: 'It was not done in 5 minutes.' });
    }
  });

  it('paused while it looks up its link sends nothing until the run is resumed', async () => {
    const w = new World();
    let there = (): void => undefined;
    w.link = () => new Promise((resolve) => (there = () => resolve('https://share.example.com/a')));
    await w.start(REPORT);
    await w.runner.report('s1', { outcome: 'done', to: 'end', headline: 'Built', summary: 'Built.' });
    w.runner.turnEnded('s1', null);
    await vi.waitFor(async () => expect((await w.run()).closing?.step).toBe('after-1'));
    await new Promise((resolve) => setTimeout(resolve, 100));
    await w.runner.control('r1', { type: 'pause' });
    there();
    await w.background.quiesce();
    expect(w.texts()).toEqual([]);
    w.link = async () => 'https://share.example.com/a';
    await w.control({ type: 'resume' });
    expect(w.texts()).toEqual(['<https://share.example.com/a|The notes>', 'next']);
  });
});

describe('stopping', () => {
  const BUILD: Stages = { build: { does: { role: 'build' }, prompt: 'Build it.', after: [slack('Built.'), slack('Failed.', { on: 'fail' }), slack('{{this.result}}', { on: 'always' }), slack('last', { on: 'always' })], to: end } };

  it('in the middle of its work ends the turn at once, is a run under way until its always steps are done, and reads stopped', async () => {
    const w = new World();
    const stopTurn = vi.fn(async () => undefined);
    Object.assign(w.host, { stopTurn, working: () => true });
    let during: Run | null = null;
    w.onPost = async () => void (during ??= await w.run());
    await w.start(BUILD);
    await w.control({ type: 'stop', reason: 'Stopped by you.' });
    expect(stopTurn).toHaveBeenCalledWith('s1', expect.stringContaining('Stopped by you.'));
    expect(during).toMatchObject({ state: 'running', closing: { result: 'stopped' } });
    expect(isStopping(during!)).toBe(true);
    const run = await w.run();
    expect(run).toMatchObject({ state: 'stopped', endedAs: 'stopped', at: 'build' });
    expect(w.texts()).toEqual(['stopped', 'last']);
    expect(states(run)).toEqual(['after-1:left out', 'after-2:left out', 'after-3:done', 'after-4:done']);
    // Told once it has stopped, not while it is stopping.
    expect(w.host.told).toHaveLength(1);
  });

  it('refuses Retry stage and Skip stage meanwhile; Stop now cuts the rest short', async () => {
    const w = new World();
    await w.start(BUILD);
    let let_ = (): void => undefined;
    const held = new Promise<void>((resolve) => (let_ = resolve));
    w.onPost = () => held;
    await w.runner.control('r1', { type: 'stop', reason: 'Stopped by you.' });
    await expect(w.runner.control('r1', { type: 'retry' })).rejects.toThrow('The run is finishing its steps (1 of 2). Wait, or stop it again to leave the rest out.');
    await expect(w.runner.control('r1', { type: 'skip' })).rejects.toThrow('finishing its steps');
    await vi.waitFor(async () => expect((await w.run()).closing?.step).toBe('after-3'));
    const cut = await w.runner.control('r1', { type: 'stop', reason: 'Stopped by you.', now: true });
    expect(cut).toMatchObject({ state: 'stopped', endedAs: 'stopped' });
    let_();
    await w.background.quiesce();
    const run = await w.run();
    expect(states(run).slice(2)).toEqual([expect.stringMatching(/^after-3:(done|not run)$/), 'after-4:not run']);
    expect(w.texts().length).toBeLessThanOrEqual(1);
  });

  it('a stage\'s session that reports after the run stopped there moves nothing', async () => {
    const w = new World();
    await w.start(BUILD);
    const held = new Promise<void>(() => undefined);
    let sending = false;
    w.onPost = () => ((sending = true), Promise.race([held, new Promise<void>((r) => setTimeout(r, 20))]));
    await w.runner.control('r1', { type: 'stop', reason: 'Stopped by you.' });
    await vi.waitFor(() => expect(sending).toBe(true));
    await expect(w.runner.report('s1', { outcome: 'done', to: 'end', headline: 'Built', summary: 'Built.' })).rejects.toThrow('not');
    await w.background.quiesce();
    expect((await w.run()).state).toBe('stopped');
  });

  it('an agent that fails for good is told once, after its last try, whatever its retries say', async () => {
    const w = new World();
    await w.start(BUILD);
    await w.report('failed');
    expect(w.texts()).toEqual([]);
    for (let i = 0; i < 5 && (await w.run()).state === 'running'; i++) await w.report('failed');
    expect(w.texts()).toEqual(['Failed.', 'failed', 'last']);
    expect(await w.run()).toMatchObject({ state: 'stopped', endedAs: 'failed' });
  });
});

describe('a run held on another computer of the account', () => {
  /** Two computers with one account: each holds its own run, each reaches the other only through the funnel. */
  const pair = () => {
    const worlds = { laptop: new World('laptop'), node: new World('node') };
    const funnels: Record<string, HeldFunnel> = {};
    const machineOf: Record<string, string> = {};
    for (const [me, world] of Object.entries(worlds)) {
      const ask = async (machine: string, op: string, args: Record<string, unknown>) => {
        // As the wire carries it: checked and read back by the operation's own definition.
        const read = CONNECT_OPS[op as 'run.stop'].check(JSON.parse(JSON.stringify(args)) as Record<string, unknown>);
        if (!read.ok) return { ok: false as const, reason: 'refused' };
        try {
          return { ok: true as const, result: await funnels[machine]!.receive(op as 'run.stop', read.value as never) };
        } catch (error) {
          return { ok: false as const, reason: (error as Error).message };
        }
      };
      const held = new HeldFunnel({ port: () => ({ ask }) as never });
      registerRunOps(held, { workspace: { runs: { get: async (id: string) => (machineOf[id] ? { machine: machineOf[id]! } : null) } }, machine: () => me, runner: world.runner, takeNote: vi.fn(), leads: { apply: vi.fn() as never, takeTicketAnswer: vi.fn() as never } });
      funnels[me] = held;
    }
    return { worlds, funnels, machineOf };
  };

  it.each([['laptop', 'node'], ['node', 'laptop']] as const)('stops, and stops now, from %s what %s runs, and reads its steps there', async (from, holder) => {
    const { worlds, funnels, machineOf } = pair();
    const w = worlds[holder];
    machineOf.r1 = holder;
    await w.start({ build: { does: { role: 'build' }, prompt: 'Build it.', after: [slack('one', { on: 'always' }), slack('two', { on: 'always' })], to: end } });
    let go = (): void => undefined;
    w.onPost = () => new Promise<void>((resolve) => (go = resolve));
    await funnels[from]!.perform('run.stop', { run: 'r1', reason: 'Stopped by you.' });
    const stopping = await w.run();
    expect(isStopping(stopping)).toBe(true);
    // What the other computer of the account reads of it, over the wire.
    const there = runsOfFields(arrivingRuns(JSON.parse(JSON.stringify(travellingRuns(runsAsFields([stopping]), { me: holder, keptOff: [] })))));
    expect(isStopping(there[0]!)).toBe(true);
    expect(there[0]!.closing).toEqual(stopping.closing);
    expect(closingSteps(there[0]!)).toEqual(closingSteps(stopping));
    await expect(funnels[from]!.perform('run.control', { run: 'r1', control: 'retry' })).rejects.toThrow('finishing its steps');
    await funnels[from]!.perform('run.stop', { run: 'r1', now: true });
    expect(await w.run()).toMatchObject({ state: 'stopped' });
    go();
    await w.background.quiesce();
    expect(states(await w.run())[1]).toBe('after-2:not run');
  });
});
