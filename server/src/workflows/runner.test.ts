// The runner carries out what the step decides (workflows/runner.ts), here against a fake of the rest of Kestrel: a
// workflow with a loop, a command, a gate and a verify stage run to its end, the same stopped by its limits, the report
// held until the turn ends, and a run picked up after a restart.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Background } from '../background/registry.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import { WorkflowsBook } from './book.ts';
import { READ_AGAIN_MS } from './run-lanes.ts';
import { WorkflowRunner } from './runner.ts';
import { FakeHost } from './test-host.ts';
import { WorkflowsService } from './service.ts';
import { Runs } from './runs.ts';

const known = async () => ({ roles: [...BUILT_IN_ROLES], agents: [{ id: 'qa1', name: 'Coastal QA' }] });

/** Build, then the tests (a command), then review (which may send it back to build), a gate, then QA. */
const definition = (limits = { stages: 20, minutes: 120 }) => ({
  name: 'Fix it',
  start: 'build',
  stages: {
    build: { does: { role: 'build' }, prompt: 'Fix the bug.', to: [{ stage: 'tests' }] },
    tests: { does: { command: 'pnpm test' }, retries: 0, to: [{ stage: 'review', when: 'pass', on: 'pass' }, { stage: 'build', when: 'fail', on: 'fail' }] },
    review: { does: { role: 'review' }, prompt: 'Review it.', retries: 0, to: [{ stage: 'build', when: 'Something to fix.' }, { stage: 'ship', when: 'Good.' }] },
    ship: { does: { gate: true }, prompt: 'Try it?', to: [{ stage: 'qa', when: 'Yes' }, { stage: 'end', when: 'No' }] },
    qa: { does: { agent: 'Coastal QA' }, prompt: 'Try it.', retries: 0, to: [{ stage: 'end', when: 'works', on: 'pass' }, { stage: 'build', when: 'a claim failed', on: 'fail' }] },
  },
  limits,
});

describe('the workflow runner', () => {
  let host: FakeHost;
  let background: Background;
  let service: WorkflowsService;
  let runner: WorkflowRunner;
  let ids: number;

  beforeEach(async () => {
    const db = memoryPersistence();
    host = new FakeHost();
    background = new Background();
    service = new WorkflowsService(new WorkflowsBook(db, () => host.t), new Runs(db), known);
    ids = 0;
    runner = new WorkflowRunner(service, host, background, () => `w${++ids}`);
  });

  const save = (limits?: { stages: number; minutes: number }) => service.save(null, definition(limits));
  const settle = () => background.quiesce();
  const current = async () => (await service.runs.get('w1'))!;
  /** A stage's session reports and ends its turn. */
  const reportAndEnd = async (session: string, outcome: 'done' | 'failed', to?: string) => {
    await runner.report(session, { outcome, to, headline: 'Stage reported', summary: `${session} ${outcome}` });
    runner.turnEnded(session, null);
    await settle();
  };

  it('takes a person\'s stop of one run while another\'s stage is still being started, and answers once it is stored', async () => {
    await save({ stages: 4, minutes: 120 });
    await runner.start('Fix it', 'lead-1', 'One.');
    /** A host's call that has begun, and what lets it end. */
    const gate = () => {
      let begun!: () => void;
      let go!: () => void;
      const entered = new Promise<void>((resolve) => (begun = resolve));
      const release = new Promise<void>((resolve) => (go = resolve));
      return { entered, go, pass: () => { begun(); return release; } };
    };
    const [starting, telling] = [gate(), gate()];
    const startStage = host.startStage;
    // Making a worktree and starting an agent takes as long as it takes.
    host.startStage = async (...args: Parameters<typeof startStage>) => { await starting.pass(); return startStage(...args); };
    const second = runner.start('Fix it', 'lead-2', 'Two.');
    await starting.entered;
    // Telling the lead is slow too, and is not waited for.
    host.tellLead = async () => void (await telling.pass());
    expect((await runner.control('w1', { type: 'stop', reason: 'Not now.' })).state).toBe('stopped');
    expect((await service.runs.get('w1'))!.state).toBe('stopped');
    expect(host.started.map((s) => s.lead)).toEqual(['lead-1']);
    await telling.entered;
    starting.go();
    await second;
    telling.go();
    await settle();
    expect(host.started.map((s) => s.lead)).toEqual(['lead-1', 'lead-2']);
  });

  // The reads of one pass, in order: the time limits, the workspaces kept for Retry, the queue.
  it.each([1, 2, 3])('when the runs cannot be read (read %i of a pass), who asked is told and it is never done; a turn that ended is taken later', async (nth) => {
    await save({ stages: 4, minutes: 120 });
    await runner.start('Fix it', 'lead', 'One.');
    await settle();
    const list = service.runs.list.bind(service.runs);
    /** The next pass's read `nth` fails, and every one after it. */
    const failing = () => {
      let reads = 0;
      return vi.spyOn(service.runs, 'list').mockImplementation(() => (++reads < nth ? list() : Promise.reject(new Error('disk'))));
    };
    // From before the first failure, which arms the timer that reads them again.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      let broken = failing();
      await expect(runner.start('Fix it', 'lead-2', 'Two.')).rejects.toThrow('nothing was done');
      broken.mockRestore();
      broken = failing();
      await expect(runner.control('w1', { type: 'pause' })).rejects.toThrow('nothing was done');
      broken.mockRestore();
      await runner.report('s1', { outcome: 'done', to: 'tests', headline: 'Built', summary: 'Built it.' });
      broken = failing();
      runner.turnEnded('s1', null);
      await settle();
      expect((await current()).at).toBe('build');
      broken.mockRestore();
      // Nothing else happens: its own timer takes it up again.
      await vi.advanceTimersByTimeAsync(READ_AGAIN_MS);
      await settle();
    } finally {
      vi.useRealTimers();
    }
    expect(await service.runs.get('w2')).toBeNull();
    expect((await current()).history.map((h) => h.stage)).toContain('build');
    expect((await current()).state).not.toBe('paused');
  });

  it('a turn that ended while the runs could not be read is taken once they can be, though another run’s stage is still being started', async () => {
    await save({ stages: 4, minutes: 120 });
    await runner.start('Fix it', 'lead-1', 'One.');
    await settle();
    await runner.report('s1', { outcome: 'done', to: 'tests', headline: 'Built', summary: 'Built it.' });
    let entered!: () => void;
    let go!: () => void;
    const starting = new Promise<void>((resolve) => (entered = resolve));
    const stuck = new Promise<void>((resolve) => (go = resolve));
    const startStage = host.startStage;
    host.startStage = async (...args: Parameters<typeof startStage>) => { if (args[0] === 'lead-2') { entered(); await stuck; } return startStage(...args); };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const second = runner.start('Fix it', 'lead-2', 'Two.');
      await starting;
      const broken = vi.spyOn(service.runs, 'list').mockRejectedValue(new Error('disk'));
      runner.turnEnded('s1', null);
      await vi.advanceTimersByTimeAsync(READ_AGAIN_MS * 2);
      expect(broken.mock.calls.length).toBeGreaterThan(1);
      expect((await current()).at).toBe('build');
      broken.mockRestore();
      await vi.advanceTimersByTimeAsync(READ_AGAIN_MS);
      expect((await current()).history.map((h) => h.stage)).toContain('build');
      go();
      await second;
      await settle();
    } finally {
      vi.useRealTimers();
    }
  });

  it('is going on with its work until every run’s step is over, and while a turn that ended waits for the runs to be read again', async () => {
    await save({ stages: 4, minutes: 120 });
    const ends = new Map<string, () => void>();
    const startStage = host.startStage;
    host.startStage = async (...args: Parameters<typeof startStage>) => { await new Promise<void>((resolve) => ends.set(args[0], resolve)); return startStage(...args); };
    const starts = [runner.start('Fix it', 'lead-1', 'One.'), runner.start('Fix it', 'lead-2', 'Two.')];
    await vi.waitFor(() => expect([...ends.keys()].sort()).toEqual(['lead-1', 'lead-2']));
    ends.get('lead-1')!();
    await starts[0];
    expect(await runner.goingOn()).toHaveLength(1);
    let rested = 0;
    runner.onStep = () => void rested++;
    ends.get('lead-2')!();
    await starts[1];
    await settle();
    expect(rested).toBeGreaterThan(0);
    expect(await runner.goingOn()).toEqual([]);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const broken = vi.spyOn(service.runs, 'list').mockRejectedValue(new Error('disk'));
      runner.turnEnded('s1', null);
      await settle();
      broken.mockRestore();
      // An update now would lose what the turn's end leads to until the next start finds it.
      expect(await runner.goingOn()).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(READ_AGAIN_MS);
      await settle();
    } finally {
      vi.useRealTimers();
    }
    expect(await runner.goingOn()).toEqual([]);
  });

  it('starts a command a restart held back once it did not happen, though another run’s stage is still being started', async () => {
    await save({ stages: 6, minutes: 120 });
    let open!: (yes: boolean) => void;
    Object.assign(host, { mayStart: () => new Promise<boolean>((resolve) => (open = resolve)) });
    await runner.start('Fix it', 'lead-1', 'One.');
    await runner.report('s1', { outcome: 'done', to: 'tests', headline: 'Built', summary: 'Built it.' });
    runner.turnEnded('s1', null);
    await vi.waitFor(() => expect(open).toBeDefined());
    expect(host.commands).toEqual([]);
    let go!: () => void;
    let starting = false;
    const stuck = new Promise<void>((resolve) => (go = resolve));
    const startStage = host.startStage;
    host.startStage = async (...args: Parameters<typeof startStage>) => { if (args[0] === 'lead-2') { starting = true; await stuck; } return startStage(...args); };
    const second = runner.start('Fix it', 'lead-2', 'Two.');
    await vi.waitFor(() => expect(starting).toBe(true));
    Object.assign(host, { mayStart: () => true });
    open(true);
    await vi.waitFor(() => expect(host.commands).toEqual(['pnpm test']));
    go();
    await second;
    await settle();
    expect(host.commands).toEqual(['pnpm test']);
  });

  it('steps two runs of one lead one at a time', async () => {
    await save({ stages: 4, minutes: 120 });
    let under = 0;
    let most = 0;
    const startStage = host.startStage;
    host.startStage = async (...args) => {
      most = Math.max(most, ++under);
      await new Promise((resolve) => setTimeout(resolve, 5));
      under--;
      return startStage(...args);
    };
    await Promise.all([runner.start('Fix it', 'lead', 'One.'), runner.start('Fix it', 'lead', 'Two.')]);
    await settle();
    expect([most, host.started.length]).toEqual([1, 2]);
  });

  it('holds the lead\'s worktree through each step: from before the run is stored, and through telling the lead its result', async () => {
    const held: string[] = [];
    const storedAtFirstHold: boolean[] = [];
    Object.assign(host, {
      holdWorktree: async (lead: string) => {
        if (!storedAtFirstHold.length) storedAtFirstHold.push(Boolean(await service.runs.get('w1')));
        held.push(lead);
        return () => void held.splice(held.indexOf(lead), 1);
      },
    });
    const told: string[][] = [];
    const tellLead = host.tellLead.bind(host);
    host.tellLead = async (run, text) => {
      told.push([...held]);
      return tellLead(run, text);
    };
    await save({ stages: 4, minutes: 120 });
    await runner.start('Fix it', 'lead', 'Broken.');
    await settle();
    await reportAndEnd('s1', 'done', 'tests');
    await reportAndEnd('s2', 'done', 'build');
    await reportAndEnd('s1', 'done', 'tests');
    expect((await current()).state).toBe('stopped');
    expect(storedAtFirstHold).toEqual([false]);
    expect(told.at(-1)).toEqual(['lead']);
    expect(held).toEqual([]);
  });

  it('runs a workflow with a loop, a command, a gate and a verify stage to its end', async () => {
    await save();
    await runner.start('fix it', 'lead', 'The button does nothing.');
    await settle();
    expect(host.started).toEqual([{ lead: 'lead', does: { role: 'build' }, title: expect.stringMatching(/^build: Fix it · .+/), id: 's1' }]);
    await reportAndEnd('s1', 'done', 'tests');
    expect(host.commands).toEqual(['pnpm test']);
    expect(host.started.map((s) => s.id)).toEqual(['s1', 's2']);
    // Review sends it back: the next turn goes to the build stage's own session.
    await reportAndEnd('s2', 'done', 'build');
    expect(host.turns.at(-1)?.session).toBe('s1');
    expect(host.turns.at(-1)?.text).toContain('visit 2');
    await reportAndEnd('s1', 'done', 'tests');
    await reportAndEnd('s2', 'done', 'ship');
    expect(host.gates).toEqual(['ship']);
    expect((await current()).state).toBe('waiting');
    await runner.control('w1', { type: 'answer', stage: 'ship', to: 'qa' });
    await settle();
    expect(host.started.at(-1)).toMatchObject({ does: { agent: 'qa1' }, id: 's3' });
    // The verify stage hands over claims, not a stage report: none failed, so it passes.
    host.claims.set('s3', { claims: [{ claim: 'The button works.', result: 'works', note: '' }], summary: 'Tried in the browser.' });
    runner.turnEnded('s3', null);
    await settle();
    const done = await current();
    expect(done.state).toBe('ended');
    expect(done.history.map((h) => `${h.stage}:${h.outcome}:${h.to}`)).toEqual([
      'build:done:tests', 'tests:passed:review', 'review:done:build', 'build:done:tests', 'tests:passed:review', 'review:done:ship', 'ship:answered:qa', 'qa:done:end',
    ]);
    expect(host.told.at(-1)).toContain('finished');
    expect(host.closed.at(-1)).toContain('reached the end');
  });

  it('stops the same workflow when it reaches its limits, and tells the lead why', async () => {
    await save({ stages: 4, minutes: 120 });
    await runner.start('Fix it', 'lead', 'Broken.');
    await settle();
    await reportAndEnd('s1', 'done', 'tests');
    await reportAndEnd('s2', 'done', 'build');
    await reportAndEnd('s1', 'done', 'tests');
    const stopped = await current();
    expect(stopped.state).toBe('stopped');
    expect(stopped.reason).toContain('limit of 4 stages');
    expect(host.told.at(-1)).toContain('stopped');
  });

  it('a failed claim sends the work back to build, by the verify stage\'s failure way', async () => {
    await save();
    await runner.start('Fix it', 'lead', 'Broken.');
    await settle();
    await reportAndEnd('s1', 'done', 'tests');
    await reportAndEnd('s2', 'done', 'ship');
    await runner.control('w1', { type: 'answer', stage: 'ship', to: 'qa' });
    await settle();
    host.claims.set('s3', { claims: [{ claim: 'The button works.', result: 'fails', note: 'Nothing happens.' }], summary: '' });
    runner.turnEnded('s3', null);
    await settle();
    expect(host.turns.at(-1)).toMatchObject({ session: 's1' });
    expect(host.turns.at(-1)?.text).toContain('Nothing happens.');
  });

  it('a failing command goes back to build', async () => {
    await save();
    host.exits = [1];
    await runner.start('Fix it', 'lead', 'Broken.');
    await settle();
    await reportAndEnd('s1', 'done', 'tests');
    expect(host.turns.at(-1)?.session).toBe('s1');
  });

  it('holds a stage report until its turn ends', async () => {
    await save();
    await runner.start('Fix it', 'lead', 'Broken.');
    await settle();
    await runner.report('s1', { outcome: 'done', to: 'tests', headline: 'Stage reported', summary: 'Fixed.' });
    await settle();
    expect(host.commands).toEqual([]);
    runner.turnEnded('s1', null);
    await settle();
    expect(host.commands).toEqual(['pnpm test']);
  });

  it('refuses a report that names no choice, naming them, and one from a session that is no stage', async () => {
    await save();
    await runner.start('Fix it', 'lead', 'Broken.');
    await settle();
    await expect(runner.report('s1', { outcome: 'done', to: 'ship', headline: 'Stage reported', summary: 'x' })).rejects.toThrow('Choose one of: "tests"');
    await expect(runner.report('nobody', { outcome: 'done', to: 'tests', headline: 'Stage reported', summary: 'x' })).rejects.toThrow('only for a session that is a stage');
    expect(runner.turnEnded('nobody', null)).toBe(false);
  });

  it('refuses a report without a one-line headline, or with one too long, and keeps a good one on the visit', async () => {
    await save();
    await runner.start('Fix it', 'lead', 'Broken.');
    await settle();
    await expect(runner.report('s1', { outcome: 'done', to: 'tests', summary: 'Fixed.' })).rejects.toThrow('Give a headline');
    await expect(runner.report('s1', { outcome: 'done', to: 'tests', headline: '   ', summary: 'Fixed.' })).rejects.toThrow('Give a headline');
    await expect(runner.report('s1', { outcome: 'done', to: 'tests', headline: 'x'.repeat(81), summary: 'Fixed.' })).rejects.toThrow('is 81 characters; keep it to 80');
    await expect(runner.report('s1', { outcome: 'done', to: 'tests', headline: 'Fixed\nand tested', summary: 'Fixed.' })).rejects.toThrow('more than one line');
    expect(runner.holdsReport('s1')).toBe(false);
    await runner.report('s1', { outcome: 'done', to: 'tests', headline: '  Button   wired to the store ', summary: 'Fixed the handler.\n\nIt now saves.' });
    runner.turnEnded('s1', null);
    await settle();
    expect((await current()).history.find((h) => h.stage === 'build')).toMatchObject({ headline: 'Button wired to the store', summary: 'Fixed the handler.\n\nIt now saves.' });
  });

  it('a turn without a report is tried again, then the run stops', async () => {
    await save();
    await runner.start('Fix it', 'lead', 'Broken.');
    await settle();
    runner.turnEnded('s1', null);
    await settle();
    expect(host.turns.at(-1)?.text).toContain('without calling stage_report');
    runner.turnEnded('s1', null);
    await settle();
    expect((await current()).state).toBe('stopped');
  });

  it('refuses a control it cannot do now with the step\'s words', async () => {
    await save();
    await runner.start('Fix it', 'lead', 'Broken.');
    await settle();
    await expect(runner.control('w1', { type: 'resume' })).rejects.toThrow('The run is not paused.');
    await runner.control('w1', { type: 'pause' });
    expect((await current()).state).toBe('paused');
  });

  it('refuses to start a workflow for another repository, or that does not exist', async () => {
    await service.save(null, { ...definition(), name: 'Other', project: 'example.com/other' });
    await expect(runner.start('Other', 'lead', 'x')).rejects.toThrow('is for the repository example.com/other');
    await expect(runner.start('Nope', 'lead', 'x')).rejects.toThrow('There is no workflow "Nope"');
  });

  it('picks a run up after a restart: a turn that ended while away is a turn without a report', async () => {
    await save();
    await runner.start('Fix it', 'lead', 'Broken.');
    await settle();
    runner.close();
    const again = new WorkflowRunner(service, host, background, () => 'w9');
    await again.boot();
    await settle();
    expect(host.turns.at(-1)).toMatchObject({ session: 's1' });
    expect(host.turns.at(-1)?.text).toContain('without calling stage_report');
    expect(again.turnEnded('s1', null)).toBe(true);
  });

  describe('a stage that asks the user', () => {
    /** Triage asks, then designs, then QA with no way for a failure: each waits on the user where it should. */
    const asks = () => service.save(null, {
      name: 'Bug reports',
      start: 'triage',
      stages: {
        triage: { does: { role: 'build' }, prompt: 'Triage it.', timeoutMinutes: 10, retries: 0, to: [{ stage: 'design', when: 'It is real.' }, { stage: 'end', when: 'Already reported.' }] },
        design: { does: { role: 'design' }, prompt: 'Draw the fix.', to: [{ stage: 'qa' }] },
        qa: { does: { agent: 'Coastal QA' }, prompt: 'Try it.', retries: 0, to: [{ stage: 'end', on: 'pass' }] },
      },
      limits: { stages: 10, minutes: 60 },
    });
    const MIN = 60_000;

    it('waits on the user past its time limit without failing, and finishes once answered', async () => {
      await asks();
      await runner.start('Bug reports', 'lead', 'The save button does nothing.');
      await settle();
      host.asks.set('s1', 'Which browser did you see it in?');
      runner.turnEnded('s1', null);
      await settle();
      expect(await current()).toMatchObject({ state: 'waiting', ask: { stage: 'triage', session: 's1', line: 'Which browser did you see it in?' } });
      host.t += 120 * MIN;
      await runner.control('w1', { type: 'timeout' }).catch(() => undefined);
      await settle();
      expect((await current()).state).toBe('waiting');
      expect(host.turns).toEqual([]);
      // The user answers in the session: its next turn, then its report.
      host.asks.delete('s1');
      runner.turnStarted('s1');
      await settle();
      expect((await current())).toMatchObject({ state: 'running', ask: null });
      await reportAndEnd('s1', 'done', 'end');
      const run = await current();
      expect(run.state).toBe('ended');
      expect(run.history.map((h) => h.outcome)).toEqual(['asked', 'replied', 'done']);
      expect(run.history[1]!.waitedMs).toBe(120 * MIN);
    });

    it('a card waiting mid-turn holds the stage\'s time too', async () => {
      await asks();
      await runner.start('Bug reports', 'lead', 'Broken.');
      await settle();
      runner.askingNow('s1', 'Allow a command outside the worktree?');
      await settle();
      expect((await current()).ask).toMatchObject({ line: 'Allow a command outside the worktree?' });
      runner.turnStarted('s1');
      await settle();
      expect((await current()).state).toBe('running');
    });

    it('a design stage waits on its card; "Looks right" has it report, and the run goes on', async () => {
      await asks();
      await runner.start('Bug reports', 'lead', 'Broken.');
      await settle();
      await reportAndEnd('s1', 'done', 'design');
      host.designs.set('s2', 'Look at the design: Save button');
      // It reported in the same turn it drew: the card still holds it.
      await runner.report('s2', { outcome: 'done', to: 'qa', headline: 'Stage reported', summary: 'Drawn.' });
      runner.turnEnded('s2', null);
      await settle();
      expect(await current()).toMatchObject({ state: 'waiting', at: 'design', ask: { kind: 'design', line: 'Look at the design: Save button' } });
      // Looks right: the designer is told, takes a turn and reports; that turn shows no new card.
      host.designs.delete('s2');
      runner.turnStarted('s2');
      await settle();
      await reportAndEnd('s2', 'done', 'qa');
      expect(await current()).toMatchObject({ state: 'running', at: 'qa' });
    });

    it('a design stage keeps how many drawings its card showed and how many were sent back, for later conditions', async () => {
      await asks();
      await runner.start('Bug reports', 'lead', 'Broken.');
      await settle();
      await reportAndEnd('s1', 'done', 'design');
      host.designs.set('s2', { line: 'Look at the design: Save button', drawings: { total: 3, revised: 0 } });
      runner.turnEnded('s2', null);
      await settle();
      // Sent back: the redraw's card shows one drawing revised.
      runner.turnStarted('s2');
      await settle();
      host.designs.set('s2', { line: 'Look at the design: Save button', drawings: { total: 3, revised: 1 } });
      runner.turnEnded('s2', null);
      await settle();
      host.designs.delete('s2');
      runner.turnStarted('s2');
      await settle();
      await reportAndEnd('s2', 'done', 'qa');
      expect((await current()).answers.design).toMatchObject({ outcome: 'approved', sentBack: 1, drawings: 3, revisedDrawings: 1 });
    });

    it('comments given with a design stage\'s approval reach the stage that runs next, beside each screen, never the designer', async () => {
      await asks();
      await runner.start('Bug reports', 'lead', 'Broken.');
      await settle();
      await reportAndEnd('s1', 'done', 'design');
      host.designs.set('s2', 'Look at the design: Save button');
      runner.turnEnded('s2', null);
      await settle();
      // Approved with comments: kept on the run before the designer is told to report.
      await runner.approvedWith('s2', '- “Save button”: Make the label bolder.\n- “Error”: Keep the red.');
      await settle();
      host.designs.delete('s2');
      runner.turnStarted('s2');
      await settle();
      expect(host.turns.filter((t) => t.session === 's2').some((t) => t.text.includes('bolder'))).toBe(false);
      await reportAndEnd('s2', 'done', 'qa');
      const brief = host.briefs.get('s3')!;
      expect(brief).toContain('The user approved the design of the stage');
      expect(brief).toContain('- “Save button”: Make the label bolder.\n- “Error”: Keep the red.');
      // The designer's own opening never carried them (it started before), and its record keeps them for a later stage.
      expect(host.briefs.get('s2')).not.toContain('bolder');
      expect((await current()).stages.design!.approvalComments).toContain('Keep the red.');
    });

    it('an approval\'s comments are kept only while the design stage waits on its card', async () => {
      await asks();
      await runner.start('Bug reports', 'lead', 'Broken.');
      await settle();
      await reportAndEnd('s1', 'done', 'design');
      await runner.approvedWith('s2', '- “Save button”: Too late.');
      await settle();
      expect((await current()).stages.design!.approvalComments).toBeUndefined();
    });

    it('a verify stage with no way for a failure waits on the user\'s choice; accepting it passes the stage', async () => {
      await asks();
      await runner.start('Bug reports', 'lead', 'Broken.');
      await settle();
      await reportAndEnd('s1', 'done', 'design');
      await reportAndEnd('s2', 'done', 'qa');
      host.claims.set('s3', { claims: [{ claim: 'Save works', result: 'fails', note: 'Nothing happens.' }], summary: '' });
      runner.turnEnded('s3', null);
      await settle();
      expect(host.shown).toEqual([{ session: 's3', author: 's2', went: null }]);
      expect(await current()).toMatchObject({ state: 'waiting', at: 'qa', ask: { kind: 'verify' } });
      await runner.accepted('s3', 'Accepted as is.');
      await settle();
      expect(await current()).toMatchObject({ state: 'ended' });
    });

    it('a verify stage whose failure has a way takes it, and its card says where the run went', async () => {
      await save();
      await runner.start('Fix it', 'lead', 'Broken.');
      await settle();
      await reportAndEnd('s1', 'done', 'tests');
      await reportAndEnd('s2', 'done', 'ship');
      await runner.control('w1', { type: 'answer', stage: 'ship', to: 'qa' });
      await settle();
      host.claims.set('s3', { claims: [{ claim: 'It works', result: 'fails', note: '' }], summary: '' });
      runner.turnEnded('s3', null);
      await settle();
      expect(host.shown.at(-1)).toEqual({ session: 's3', author: 's2', went: 'The run went on to "build"' });
      expect((await current()).at).toBe('build');
    });

    it('put away unanswered pauses it at the stage; a reply takes it up again', async () => {
      await asks();
      await runner.start('Bug reports', 'lead', 'Broken.');
      await settle();
      host.asks.set('s1', 'Which browser?');
      runner.turnEnded('s1', null);
      await settle();
      await runner.declined('s1', 'You put it away.');
      expect(await current()).toMatchObject({ state: 'paused', at: 'triage', reason: 'You put it away.' });
      runner.turnStarted('s1');
      await settle();
      expect(await current()).toMatchObject({ state: 'running', at: 'triage' });
    });

    it('still waits after a restart, and carries on when answered then', async () => {
      await asks();
      await runner.start('Bug reports', 'lead', 'Broken.');
      await settle();
      host.asks.set('s1', 'Which browser?');
      runner.turnEnded('s1', null);
      await settle();
      await runner.close();
      const again = new WorkflowRunner(service, host, background, () => 'w9');
      await again.boot();
      await settle();
      expect(await current()).toMatchObject({ state: 'waiting', ask: { stage: 'triage' } });
      expect(host.turns).toEqual([]);
      host.asks.delete('s1');
      again.turnStarted('s1');
      await settle();
      await again.report('s1', { outcome: 'done', to: 'end', headline: 'Stage reported', summary: 'Already reported.' });
      again.turnEnded('s1', null);
      await settle();
      expect((await current()).state).toBe('ended');
    });

    it('a turn that ended asking while Kestrel was away waits on the user after the restart', async () => {
      await asks();
      await runner.start('Bug reports', 'lead', 'Broken.');
      await settle();
      await runner.close();
      host.asks.set('s1', 'Which browser?');
      const again = new WorkflowRunner(service, host, background, () => 'w9');
      await again.boot();
      await settle();
      expect(await current()).toMatchObject({ state: 'waiting', ask: { line: 'Which browser?' } });
    });
  });
});
