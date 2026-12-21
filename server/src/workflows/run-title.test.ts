// A new run gets a generated title as a session does (workflows/run-title.ts, the runner's `titleLater`): through the
// real runner, with a host whose title comes back after the run has started, and the pure rules on their own.
import { beforeEach, describe, expect, it } from 'vitest';
import { Background } from '../background/registry.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/shared/roles';
import { PR_WORKFLOW_ID } from '@kestrel/agent-contract/shared/pr-workflow-definition';
import type { Run } from '@kestrel/agent-contract/shared/workflow-run';
import { runIsMine, runOfField, runsAsFields } from '../shared/account-runs.ts';
import { WorkflowsBook } from './book.ts';
import { leadTitleOf, runNameOf, runTitleOf, titledRun, wantsTitle } from './run-title.ts';
import { WorkflowRunner } from './runner.ts';
import { Runs } from './runs.ts';
import { WorkflowsService } from './service.ts';
import { FakeHost } from './test-host.ts';

const known = async () => ({ roles: [...BUILT_IN_ROLES], agents: [] });
const definition = { name: 'Change', start: 'build', stages: { build: { does: { role: 'build' }, prompt: 'Do it.', to: [{ stage: 'end' }] } }, limits: { stages: 5, minutes: 60 } };
const ASKED = 'Use the infrastructure change request workflow. Raise the concurrency of the CI runner to 2 and restart it.';

describe('a new run is given a generated title', () => {
  let host: FakeHost;
  let background: Background;
  let service: WorkflowsService;
  let runner: WorkflowRunner;
  let asked: string[];
  let answer: (title: string | null) => void;

  beforeEach(async () => {
    const db = memoryPersistence();
    host = new FakeHost();
    background = new Background();
    service = new WorkflowsService(new WorkflowsBook(db, () => host.t), new Runs(db), known);
    runner = new WorkflowRunner(service, host, background, () => 'w1');
    asked = [];
    // The title comes back only when the test says, after the run has started and been stored.
    Object.assign(host, { titleRun: (text: string) => { asked.push(text); return new Promise<string | null>((resolve) => { answer = resolve; }); } });
    await service.save(null, definition);
  });

  const stored = async () => (await service.runs.get('w1'))!;

  it('names the run in a few words once the title comes back, and moves its change time so the account takes it', async () => {
    await runner.start('Change', 'lead', ASKED);
    const before = await stored();
    expect(before.input.title).toBeUndefined();
    expect(asked).toEqual([ASKED]);
    host.t = 5_000;
    answer('Raise CI runner concurrency');
    await background.quiesce();
    const after = await stored();
    expect(after.input.title).toBe('Raise CI runner concurrency');
    expect(after.input.text).toBe(ASKED);
    expect(after.updatedAt).toBe(5_000);
    // The account's other computers read the run back field by field: the title comes with it.
    const [key, [, value]] = Object.entries(runsAsFields([after]))[0]!;
    expect(runOfField(key, value)?.input).toMatchObject({ title: 'Raise CI runner concurrency', text: ASKED });
  });

  const renames = () => {
    const renamed: [string, string, string][] = [];
    Object.assign(host, { retitleSession: async (id: string, from: string, to: string) => { renamed.push([id, from, to]); return true; } });
    return renamed;
  };

  it('renames a workspace lead made for the run from the name it was made with', async () => {
    const renamed = renames();
    Object.assign(host, { prepareLead: async () => ({ lead: 'made', created: { title: 'Change' } }) });
    await runner.start('Change', 'lead', ASKED);
    answer('Raise CI runner concurrency');
    await background.quiesce();
    expect((await stored()).lead).toBe('made');
    expect(renamed).toEqual([['made', 'Change', 'Raise CI runner concurrency']]);
  });

  it('never renames the session the run was started from, or a lead it reused', async () => {
    const renamed = renames();
    await runner.start('Change', 'lead', ASKED);
    answer('Raise CI runner concurrency');
    await background.quiesce();
    expect((await stored()).lead).toBe('lead');
    Object.assign(host, { prepareLead: async () => ({ lead: 'lead' }) });
    const reused = new WorkflowRunner(service, host, background, () => 'w2');
    await reused.start('Change', 'lead', ASKED);
    answer('Raise CI runner concurrency');
    await background.quiesce();
    expect((await service.runs.get('w2'))!.input.title).toBe('Raise CI runner concurrency');
    expect(renamed).toEqual([]);
  });

  it('renames a lead made while the title came back, once the step publishes it (options answered first)', async () => {
    const renamed = renames();
    await service.save(null, { ...definition, name: 'Choose', options: [
      { id: 'order', label: 'Order', kind: 'choice', values: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], required: true },
    ] });
    let made: (lead: { lead: string; created: { title: string } }) => void = () => undefined;
    const preparing: Run[] = [];
    Object.assign(host, { prepareLead: (run: Run) => { preparing.push(run); return new Promise((resolve) => { made = resolve; }); } });
    // Not quiesced: the title still being asked for keeps the background busy.
    expect((await runner.start('Choose', 'lead', ASKED)).state).toBe('waiting');
    const answering = runner.control('w1', { type: 'options', answers: { order: 'a' } });
    while (!preparing.length) await new Promise((resolve) => setTimeout(resolve, 0));
    expect(preparing[0]!.input.title).toBeUndefined();
    // The title lands while the workspace is being made: the run has no new lead yet, so nothing is renamed then.
    answer('Raise CI runner concurrency');
    while (!(await stored()).input.title) await new Promise((resolve) => setTimeout(resolve, 0));
    expect(renamed).toEqual([]);
    made({ lead: 'made', created: { title: 'Choose' } });
    await answering;
    await background.quiesce();
    expect((await stored()).lead).toBe('made');
    expect(renamed).toEqual([['made', 'Choose', 'Raise CI runner concurrency']]);
  });

  it('names a later stage\'s session after the run once it has its title', async () => {
    await service.save(null, { ...definition, name: 'Two', start: 'build', stages: {
      build: { does: { role: 'build' }, prompt: 'Do it.', to: [{ stage: 'check' }] },
      check: { does: { role: 'build' }, prompt: 'Check it.', to: [{ stage: 'end' }] },
    } });
    await runner.start('Two', 'lead', ASKED);
    expect(host.started[0]!.title).toMatch(/^build: Two · /);
    answer('Raise CI runner concurrency');
    await background.quiesce();
    expect(runNameOf(await stored())).toBe('Raise CI runner concurrency');
    await runner.report(host.started[0]!.id, { outcome: 'done', to: 'check', headline: 'Built', summary: 'Built it.' });
    runner.turnEnded(host.started[0]!.id, null);
    await background.quiesce();
    expect(host.started[1]!.title).toMatch(/^check: Raise CI runner concurrency · /);
  });

  it('keeps the first line when no title comes back, or one with a key shape in it', async () => {
    await runner.start('Change', 'lead', ASKED);
    answer(null);
    await background.quiesce();
    expect((await stored()).input.title).toBeUndefined();
    expect(runTitleOf('Rotate ' + 'sk-' + 'ant-api03-' + 'abcdefghijklmnopqrstuvwxyz0123456789')).toBeNull();
  });

  it('leaves a run that was given a title meanwhile', async () => {
    await runner.start('Change', 'lead', ASKED);
    await service.runs.change('w1', (run) => ({ write: run ? { ...run, input: { ...run.input, title: 'Given' } } : null, answer: undefined }));
    answer('Generated');
    await background.quiesce();
    expect((await stored()).input.title).toBe('Given');
  });

  it('asks nothing of a host that cannot title', async () => {
    delete (host as Partial<FakeHost> & { titleRun?: unknown }).titleRun;
    await runner.start('Change', 'lead', ASKED);
    await background.quiesce();
    expect(asked).toEqual([]);
    expect((await stored()).input.title).toBeUndefined();
  });
});

describe('the rules for a run\'s generated title', () => {
  const run = (over: Partial<Run['input']> = {}, workflow = 'wf1'): Pick<Run, 'input' | 'workflow'> =>
    ({ input: { kind: 'session', text: ASKED, session: 's1', ...over } as Run['input'], workflow: { id: workflow, version: 1, name: 'Change' } });

  it('titles a run with words to title and no title of its own, never the pull request workflow or an unchained schedule', () => {
    expect(wantsTitle(run())).toBe(true);
    expect(wantsTitle(run({ title: 'From the request' }))).toBe(false);
    expect(wantsTitle(run({ text: '  ' }))).toBe(false);
    expect(wantsTitle(run({}, PR_WORKFLOW_ID))).toBe(false);
    expect(wantsTitle(run({ kind: 'schedule' } as Partial<Run['input']>))).toBe(false);
    expect(wantsTitle(run({ kind: 'schedule', chain: { run: 'w0', stage: 's', workflowName: 'Nightly', depth: 1 } } as Partial<Run['input']>))).toBe(true);
  });

  it('names a run\'s sessions by its title once it has one, else by its workflow', () => {
    const def = { name: 'Infrastructure change request' } as Run['def'];
    expect(leadTitleOf({ def, input: run().input })).toBe('Infrastructure change request');
    expect(leadTitleOf({ def, input: run({ title: 'Runner 03: concurrency 2' }).input })).toBe('Runner 03: concurrency 2');
    expect(leadTitleOf({ def: { name: 'x'.repeat(80) } as Run['def'], input: run().input })).toHaveLength(60);
  });

  it('cleans the title to one line and writes it only to a run this computer holds that has none yet', () => {
    expect(runTitleOf('  Upgrade\n the CI   runner ')).toBe('Upgrade the CI runner');
    const mine = { id: 'w1', machine: 'm1', updatedAt: 10, input: { kind: 'session', text: ASKED, session: 's1' } } as unknown as Run;
    expect(titledRun(mine, 'T', 'm1', 20, runIsMine)?.input.title).toBe('T');
    expect(titledRun(mine, 'T', 'm1', 5, runIsMine)?.updatedAt).toBe(10);
    expect(titledRun({ ...mine, machine: 'other' }, 'T', 'm1', 20, runIsMine)).toBeNull();
    expect(titledRun(null, 'T', 'm1', 20, runIsMine)).toBeNull();
  });
});
