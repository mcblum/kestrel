// The factories' schedule jobs kept through what happens to the account's computers (workflows/inputs/schedule.ts): one
// goes only with its input. The books are real and in memory; what is known of the computers is the test's to change.
import { afterEach, describe, expect, it } from 'vitest';
import type { AccountComputers } from '@kestrel/agent-contract/computers';
import { bookWithFactoryChange, bookWithInput, bookWithNewFactory, bookWithoutFactory, bookWithoutInput, type FactoryInput } from '@kestrel/agent-contract/factories';
import { bookWithInputSwitch, bookWithNew, bookWithoutWorkflow, bookWithRun, bookWithWorkflow, bookWithout, jobFieldsOf, jobOf, jobsOf, MAX_JOBS, workflowOf } from '@kestrel/factories';
import type { Fields } from '@kestrel/agent-contract/sidebar';
import { INPUTS_OFF, parseWorkflow, STORED, type Workflow } from '@kestrel/agent-contract/workflows';
import { nextOccurrence } from '@kestrel/agent-contract/workflows';
import { Background } from '../../background/registry.ts';
import { FieldBook } from '../../field-book.ts';
import { memoryPersistence } from '../../persistence/memory.ts';
import { WorkflowComputers } from '../computers.ts';
import { factoryJobId, factoryJobsWanted, FactorySchedules, workflowJobsStep } from './schedule.ts';

const APP = 'example.com/app';
const FACTORY = 'fac-1';
const INPUT = 'hourly-input';
const JOB = factoryJobId(FACTORY, INPUT);
const START = Date.parse('2026-01-01T03:10Z');

const list = (...computers: [string, string][]): AccountComputers => ({ state: 'read', here: 'dev-1', computers: [['dev-1', 'Laptop'] as [string, string], ...computers].map(([id, name]) => ({ id, name })) });
const READ = list(['dev-2', 'Worker']);
/** As after a restart: the keyring's names, from when each computer joined. */
const STALE: AccountComputers = { ...list(['dev-2', 'Old name']), state: 'unread' };
const EMPTY: AccountComputers = { ...list(), state: 'unread' };

const workflow = (on: string[]): Workflow => {
  const p = parseWorkflow({ name: 'Nightly', project: APP, on, stages: { look: { does: { role: 'build' }, prompt: 'Look.', to: [{ stage: 'end' }] } } }, STORED);
  if (!p.ok) throw new Error(p.problem);
  return p.workflow;
};
const input = (over: Partial<FactoryInput> = {}): FactoryInput => ({ id: INPUT, factory: FACTORY, name: 'Hourly', on: true, pin: { workflow: 'w1', project: null }, at: 1, spec: { kind: 'schedule', schedule: { rule: 'FREQ=HOURLY', zone: 'UTC', from: '2026-01-01T00:00' }, text: 'Look.' } as FactoryInput['spec'], ...over });

let open: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of open.reverse()) await close();
  open = [];
});

async function desk(on: string[], account: AccountComputers = READ) {
  const clock = { t: START };
  const now = () => clock.t;
  const books = { factories: new FieldBook(memoryPersistence(), 'f', now), workflows: new FieldBook(memoryPersistence(), 'w', now), jobs: new FieldBook(memoryPersistence(), 'j', now) };
  const known = { account };
  const listeners = new Set<() => void>();
  const onComputers = (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  const background = new Background();
  await books.factories.change((b, at) => ({ book: bookWithInput(bookWithNewFactory(b, FACTORY, { at, by: 'dev-1' }, { name: 'Shop', projects: [APP] }, at), input(), at), answer: undefined }));
  await books.workflows.change((b, at) => ({ book: bookWithInputSwitch(bookWithWorkflow(b, 'w1', { at, by: 'dev-1' }, workflow(on), at, FACTORY), 'schedule', true, at), answer: undefined }));
  /** Kestrel opened (again) on the same books. */
  const start = () => {
    const schedules = new FactorySchedules({ ...books, registry: background, computers: () => known.account, onComputers });
    const mover = new WorkflowComputers({ workflows: books.workflows, registry: background, computers: () => known.account, onComputers });
    const close = async () => {
      await schedules.close();
      await mover.close();
    };
    open.push(close);
    return close;
  };
  const close = start();
  await background.quiesce();
  return {
    books, clock, close,
    settle: () => background.quiesce(),
    async know(next: AccountComputers) {
      known.account = next;
      listeners.forEach((listener) => listener());
      await background.quiesce();
    },
    async restart(next: AccountComputers, meanwhile?: () => Promise<unknown>) {
      await close();
      await meanwhile?.();
      known.account = next;
      start();
      await background.quiesce();
    },
    job: async () => jobOf(await books.jobs.book(), JOB),
    named: async () => workflowOf(await books.workflows.book(), 'w1')!,
  };
}
const ran = (d: Awaited<ReturnType<typeof desk>>) => d.books.jobs.change((b, at) => ({ book: bookWithRun(b, JOB, '29453000', 'end', { outcome: 'ok', summary: 'Done.', at }, at), answer: undefined }));

describe('a factory schedule\'s job', () => {
  it('stays with its runs over a restart where the name it was saved by is not known, or the computer is missing', async () => {
    for (const after of [STALE, EMPTY]) {
      const d = await desk(['dev-2']);
      await ran(d);
      // Saved by name meanwhile, as a Kestrel from before this did.
      const before = await d.job();
      expect(before).toMatchObject({ on: ['dev-2'], runs: [{ occurrence: '29453000' }] });
      await d.restart(after, () => d.books.workflows.change((b, at) => ({ book: bookWithWorkflow(b, 'w1', { at, by: 'dev-1' }, workflow(['Worker']), at, FACTORY), answer: undefined })));
      expect((await d.named()).def.on).toEqual(['Worker']);
      expect(await d.job()).toEqual(before);
      await d.know(READ);
      expect((await d.named()).def.on).toEqual(['dev-2']);
      expect(await d.job()).toEqual(before);
    }
  });

  it('comes back by itself once it was removed wrongly, from its first occurrence after that', async () => {
    const d = await desk(['Worker'], STALE);
    await d.books.jobs.change((b, at) => ({ book: bookWithout(b, JOB, at), answer: undefined }));
    await d.settle();
    d.clock.t += 60_000;
    await d.know(READ);
    const job = (await d.job())!;
    expect(job).toMatchObject({ on: ['dev-2'], runs: [] });
    expect(nextOccurrence(job.schedule, job.head.at).at).toBe(Date.parse('2026-01-01T04:00Z'));
    // Another computer's Kestrel, from before this rule, removes it again: that alone brings it back.
    await d.books.jobs.change((b, at) => ({ book: bookWithout(b, JOB, at), answer: undefined }));
    expect(await d.job()).toBeNull();
    await d.settle();
    expect(await d.job()).toMatchObject({ on: ['dev-2'] });
  });

  it('is made naming what its workflow names when no such computer is there, and never another one', async () => {
    const d = await desk(['Attic']);
    expect(await d.job()).toMatchObject({ on: ['Attic'], paused: false });
    await d.know(list(['dev-2', 'Worker'], ['dev-3', 'attic']));
    expect(await d.job()).toMatchObject({ on: ['dev-3'] });
    // Removed from the account: the job stays, still naming it.
    await d.know(READ);
    expect(await d.job()).toMatchObject({ on: ['dev-3'] });
  });

  it('stays where it is when a computer is renamed, as do the workflow and its version', async () => {
    const d = await desk(['Worker']);
    const [job, before] = [await d.job(), await d.named()];
    expect(before).toMatchObject({ version: 1, def: { on: ['dev-2'] } });
    await d.know(list(['dev-2', 'Build box']));
    // Another computer takes its old name.
    await d.know(list(['dev-2', 'Build box'], ['dev-3', 'Worker']));
    expect(await d.job()).toEqual(job);
    expect(await d.named()).toEqual(before);
  });

  it('is one job on the computer it is on when its workflow names none, whoever looks', async () => {
    const d = await desk([]);
    expect(await d.job()).toMatchObject({ on: ['dev-1'] });
    await d.restart({ ...READ, here: 'dev-2' });
    expect(await d.job()).toMatchObject({ on: ['dev-1'] });
  });

  it('waits for room when the account has all the jobs it may, and writes nothing over and over meanwhile', () => {
    const factories = [40, 40, 21].map((count, f) => ({ id: `fac-${f}`, name: `Shop ${f}`, projects: [APP], inputs: Array.from({ length: count }, (_, n) => input({ id: `input-${n}`, factory: `fac-${f}`, pin: null })) }));
    const step = (book: Fields, now: number, onlyMissing: boolean, over: readonly string[] = []) => {
      const wanted = factoryJobsWanted({ factories: factories.map((f) => ({ ...f, inputs: f.inputs.filter((i) => !over.includes(factoryJobId(f.id, i.id))) })), workflows: [], switches: { ...INPUTS_OFF, schedule: true }, account: READ, jobs: new Map(jobsOf(book).map((job) => [job.id, job])) });
      return workflowJobsStep(book, wanted, (at) => over.includes(factoryJobId(at.factory, at.input)), 'dev-1', now, onlyMissing);
    };
    const ids = (book: Fields) => jobsOf(book).map((job) => job.id).sort();
    // One job of the user's own counts too: it stays, and two of the schedules wait.
    const own = bookWithNew({}, 'own', { at: 1, by: 'dev-1' }, { ...jobFieldsOf(jobsOf(step({}, 1, false))[0]!), def: { name: 'Own', project: APP, agent: 'claude', model: '', prompt: 'Look.', timeoutMinutes: 5, needs: [], check: null } }, 1);
    expect(ids(own)).toEqual(['own']);
    const full = step(own, 2, false);
    expect(ids(full)).toHaveLength(MAX_JOBS);
    expect(ids(full)).toContain('own');
    expect(step(full, 3, true)).toBe(full);
    expect(step(full, 4, false)).toBe(full);
    // One goes: in the same pass one that waited takes its place, and it settles again.
    const gone = ids(full).find((id) => id !== 'own')!;
    const next = step(full, 5, false, [gone]);
    // Read once: reading a full book for each of its jobs took this test past its time limit on a busy machine.
    const after = ids(next);
    expect(after).toHaveLength(MAX_JOBS);
    expect(after).not.toContain(gone);
    expect(ids(full).filter((id) => id !== gone).every((id) => after.includes(id))).toBe(true);
    expect(step(next, 6, true, [gone])).toBe(next);
  });

  it('is not written over and over by two computers that know the account differently', async () => {
    const d = await desk(['Worker', 'Laptop']);
    expect(await d.job()).toMatchObject({ on: ['dev-2', 'dev-1'] });
    // What the other computer wrote, which has not read that dev-2 joined.
    await d.books.jobs.set({ [`j|${JOB}|on`]: ['dev-1'] });
    await d.settle();
    expect(await d.job()).toMatchObject({ on: ['dev-1'] });
    await d.know(list(['dev-2', 'Worker'], ['dev-3', 'Attic']));
    expect(await d.job()).toMatchObject({ on: ['dev-2', 'dev-1'] });
  });

  it('is removed with its input: removed, off, no schedule, no project, or its factory gone', async () => {
    const changes: ((d: Awaited<ReturnType<typeof desk>>) => Promise<unknown>)[] = [
      (d) => d.books.factories.change((b, at) => ({ book: bookWithoutInput(b, FACTORY, INPUT, at), answer: undefined })),
      (d) => d.books.factories.change((b, at) => ({ book: bookWithInput(b, input({ on: false }), at), answer: undefined })),
      (d) => d.books.factories.change((b, at) => ({ book: bookWithInput(b, input({ spec: { kind: 'ticket', source: null, assigned: true, label: null } as FactoryInput['spec'] }), at), answer: undefined })),
      (d) => d.books.factories.change((b, at) => ({ book: bookWithoutFactory(b, FACTORY, at), answer: undefined })),
      (d) => d.books.factories.change((b, at) => ({ book: bookWithFactoryChange(bookWithInput(b, input({ pin: null }), at), FACTORY, { projects: [] }, at), answer: undefined })),
    ];
    for (const change of changes) {
      const d = await desk(['Worker']);
      // Said even while the computers are not known: it is the input that decides.
      await d.know(EMPTY);
      expect(await d.job()).not.toBeNull();
      await change(d);
      await d.settle();
      expect(await d.job()).toBeNull();
    }
  });

  it('stays with its runs when it arrives before the input, or the project, it is kept for', async () => {
    const d = await desk(['Worker']);
    // Pinned to nothing, so only the factory's projects say where its job lives.
    await d.books.factories.change((b, at) => ({ book: bookWithInput(b, input({ pin: null }), at), answer: undefined }));
    await d.settle();
    await ran(d);
    const job = await d.job();
    expect(job).toMatchObject({ def: { project: APP }, runs: [{ occurrence: '29453000' }] });
    const jobs = await d.books.jobs.book();
    const factories = await d.books.factories.book();
    const without = (part: string) => Object.fromEntries(Object.entries(factories).filter(([key]) => !key.startsWith(`f|${FACTORY}|${part}|`)));
    // Another computer of the account: it knows the factory, and the rest of it has not arrived. Another project taken
    // out of the factory before says nothing of this job's.
    const oldProjectGone = { ...without('p'), [`f|${FACTORY}|p|example.com/old`]: [START, null] as [number, null] };
    for (const known of [without('i'), without('p'), oldProjectGone]) {
      const books = { factories: new FieldBook(memoryPersistence(), 'f', () => START), workflows: new FieldBook(memoryPersistence(), 'w', () => START), jobs: new FieldBook(memoryPersistence(), 'j', () => START) };
      await books.workflows.change((b, at) => ({ book: bookWithInputSwitch(b, 'schedule', true, at), answer: undefined }));
      await books.factories.change(() => ({ book: known, answer: undefined }));
      const background = new Background();
      const schedules = new FactorySchedules({ ...books, registry: background, computers: () => READ });
      open.push(() => schedules.close());
      await background.quiesce();
      await books.jobs.change(() => ({ book: jobs, answer: undefined }));
      await background.quiesce();
      expect(jobOf(await books.jobs.book(), JOB)).toEqual(job);
      // Then the rest arrives.
      await books.factories.change(() => ({ book: factories, answer: undefined }));
      await background.quiesce();
      expect(jobOf(await books.jobs.book(), JOB)).toEqual(job);
    }
  });

  it('stays while its input cannot be read here, or its workflow is not here', async () => {
    const d = await desk(['Worker']);
    await d.books.factories.set({ [`f|${FACTORY}|i|${INPUT}`]: '{"name":"Hourly","spec":{"kind":"later"}}' });
    await d.settle();
    expect(await d.job()).toMatchObject({ on: ['dev-2'] });
    await d.books.factories.change((b, at) => ({ book: bookWithInput(b, input(), at), answer: undefined }));
    await d.books.workflows.change((b, at) => ({ book: bookWithoutWorkflow(b, 'w1', at), answer: undefined }));
    await d.settle();
    expect(await d.job()).toMatchObject({ on: ['dev-2'] });
  });

  it('leaves the account\'s jobs where they are while signed out, and runs here with no account', async () => {
    const d = await desk(['Worker']);
    await d.know({ state: 'none', here: null, computers: [] });
    expect(await d.job()).toMatchObject({ on: ['dev-2'] });
    const alone = await desk(['Worker'], { state: 'none', here: null, computers: [] });
    expect(await alone.job()).toMatchObject({ on: ['local'], head: { by: 'local' } });
    expect((await alone.named()).def.on).toEqual(['Worker']);
  });
});
