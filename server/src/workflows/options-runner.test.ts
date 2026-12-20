// The runner with options, conditions and gates that ask (workflows/runner.ts), against a fake of the rest of Kestrel:
// answers refused before anything is stored, stage_report refused naming the ways open, a start that waits for its
// options and is answered, and a gate whose form is open when Kestrel restarts, answered after it.
import { beforeEach, describe, expect, it } from 'vitest';
import { Background } from '../background/registry.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import type { Persistence } from '../persistence/types.ts';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/shared/roles';
import { WorkflowsBook } from './book.ts';
import { WorkflowRunner } from './runner.ts';
import { FakeHost } from './test-host.ts';
import { WorkflowsService } from './service.ts';
import { Runs } from './runs.ts';

const known = async () => ({ roles: [...BUILT_IN_ROLES], agents: [] });

const definition = {
  name: 'Review flow',
  options: [
    { id: 'order', label: 'Order', kind: 'choice', values: [{ id: 'draft', label: 'Open a draft first' }, { id: 'review', label: 'Review first' }], required: true },
  ],
  start: 'review',
  stages: {
    review: { does: { role: 'review' }, prompt: 'Review it.', to: [
      { stage: 'ask', when: 'It passes.', if: { field: 'order', equals: 'draft' } },
      { stage: 'end', when: 'Open the request.', if: { field: 'order', equals: 'review' } },
    ] },
    ask: { does: { gate: true }, prompt: 'Mark it ready?', form: [{ id: 'note', label: 'Note', kind: 'text', required: true }], to: [{ stage: 'end', when: 'Mark it ready' }] },
  },
};

describe('the runner with options and gates that ask', () => {
  let db: Persistence;
  let host: FakeHost;
  let background: Background;
  let service: WorkflowsService;
  let runner: WorkflowRunner;

  const make = () => {
    background = new Background();
    service = new WorkflowsService(new WorkflowsBook(db, () => host.t), new Runs(db), known);
    let ids = 0;
    runner = new WorkflowRunner(service, host, background, () => `w${++ids}`);
  };

  beforeEach(async () => {
    db = memoryPersistence();
    host = new FakeHost();
    make();
    await service.save(null, definition);
  });

  const settle = () => background.quiesce();
  const current = async () => (await service.runs.get('w1'))!;

  it('refuses an unknown option or a wrong kind before anything is stored, naming the field', async () => {
    await expect(runner.start('review flow', 'lead', '', { colour: 'red' })).rejects.toThrow('there is no field "colour"');
    await expect(runner.start('review flow', 'lead', '', { order: 'later' })).rejects.toThrow('"Order" (order): one of "draft", "review".');
    expect(await service.runs.list()).toEqual([]);
  });

  it('waits for a required option on a card, then starts with the answer', async () => {
    const run = await runner.start('review flow', 'lead', 'Ship it.');
    await settle();
    expect(run).toMatchObject({ state: 'waiting', at: null });
    expect(host.optionAsks).toEqual(['w1']);
    expect(host.started).toEqual([]);
    await expect(runner.control('w1', { type: 'options', answers: { order: 'soon' } })).rejects.toThrow('one of "draft", "review"');
    await runner.control('w1', { type: 'options', answers: { order: 'review' } });
    await settle();
    expect(await current()).toMatchObject({ state: 'running', at: 'review', options: { order: 'review' } });
    expect(host.started).toHaveLength(1);
  });

  it('refuses stage_report naming a way closed for the answers, and names the ones open', async () => {
    await runner.start('review flow', 'lead', '', { order: 'review' });
    await settle();
    await expect(runner.report('s1', { outcome: 'done', to: 'ask', headline: 'Stage reported', summary: 'Good.' })).rejects.toThrow('"ask" is not open to this stage for this run\'s answers. Choose one of: "end" (Open the request.).');
    await expect(runner.report('s1', { outcome: 'done', to: 'end', headline: 'Stage reported', summary: 'Good.' })).resolves.toContain('on to "end"');
  });

  it('keeps a gate waiting with its form across a restart, and takes its answer after it', async () => {
    await runner.start('review flow', 'lead', '', { order: 'draft' });
    await settle();
    await runner.report('s1', { outcome: 'done', to: 'ask', headline: 'Stage reported', summary: 'Good.' });
    runner.turnEnded('s1', null);
    await settle();
    expect(host.gates).toEqual(['ask']);
    expect(await current()).toMatchObject({ state: 'waiting', at: 'ask' });

    // Kestrel restarts while the person is filling in the gate's form.
    await runner.close();
    make();
    await runner.boot();
    await settle();
    expect(await current()).toMatchObject({ state: 'waiting', at: 'ask' });
    await expect(runner.control('w1', { type: 'answer', stage: 'ask', to: 'end', answers: {} })).rejects.toThrow('"Note" (note) is required.');
    await runner.control('w1', { type: 'answer', stage: 'ask', to: 'end', answers: { note: 'Ready after the fix.' } });
    await settle();
    expect(await current()).toMatchObject({ state: 'ended', answers: { ask: { note: 'Ready after the fix.' }, review: { outcome: 'done', sentBack: 0, failures: 0 } } });
  });

  it('raises a gate\'s card again after a restart when it is not there, and leaves one that is', async () => {
    await runner.start('review flow', 'lead', '', { order: 'draft' });
    await settle();
    await runner.report('s1', { outcome: 'done', to: 'ask', headline: 'Stage reported', summary: 'Good.' });
    runner.turnEnded('s1', null);
    await settle();
    expect(await current()).toMatchObject({ state: 'waiting', at: 'ask', lead: 'lead' });

    // Kestrel stopped after storing the wait and before the card was raised: the conversation has no card.
    await runner.close();
    host.gates = [];
    host.hasAskCard = async () => false;
    make();
    await runner.boot();
    await settle();
    expect(host.gates).toEqual(['ask']);
    expect(await current()).toMatchObject({ state: 'waiting', at: 'ask' });

    // A restart with the card open raises nothing.
    await runner.close();
    host.gates = [];
    host.hasAskCard = async () => true;
    make();
    await runner.boot();
    await settle();
    expect(host.gates).toEqual([]);
  });

  it('raises the options card again after a restart when it is not there, and leaves one that is', async () => {
    await runner.start('review flow', 'lead', '', { order: 'draft' }, true);
    await settle();
    expect(await current()).toMatchObject({ state: 'waiting', lead: 'lead', startWait: { given: { order: 'draft' }, at: 0 } });

    await runner.close();
    host.optionAsks = [];
    host.hasAskCard = async () => false;
    make();
    await runner.boot();
    await settle();
    expect(host.optionAsks).toEqual(['w1']);

    await runner.close();
    host.optionAsks = [];
    host.hasAskCard = async () => true;
    make();
    await runner.boot();
    await settle();
    expect(host.optionAsks).toEqual([]);
    // Answered after the restart, it starts.
    await runner.control('w1', { type: 'options', answers: {} });
    await settle();
    expect((await current()).startWait).toBeNull();
  });

  it('asks first when the start says so, even with every option answered', async () => {
    const run = await runner.start('review flow', 'lead', '', { order: 'draft' }, true);
    await settle();
    expect(run.startWait).toEqual({ given: { order: 'draft' }, at: 0 });
    expect(host.optionAsks).toEqual(['w1']);
  });
});
