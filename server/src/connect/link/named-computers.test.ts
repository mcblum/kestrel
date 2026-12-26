// The account's computers as something saved names them (`namedComputers`), between two real desks of one account: after
// a restart, until Kestrel Connect answers, only the keyring says who they are, and it holds each computer's name from
// when it joined. A factory's schedule for a workflow saved by the name used since was deleted for the account by that.
import { afterEach, expect, it } from 'vitest';
import { bookWithInput, bookWithNewFactory, type FactoryInput } from '@kestrel/agent-contract/factories';
import { bookWithInputSwitch, bookWithWorkflow, jobsOf, workflowOf } from '@kestrel/factories';
import { parseWorkflow, STORED } from '@kestrel/agent-contract/workflows';
import { until } from '../../test-agent.ts';
import { startWorkflowInputs } from '../../workflows/inputs/start.ts';
import type { KestrelConnect } from './connect.ts';
import { account, closeDesks, type Desk } from './two-desks.ts';

afterEach(closeDesks);

const nightly = (on: string[]) => {
  const p = parseWorkflow({ name: 'Nightly', on, stages: { look: { does: { role: 'build' }, prompt: 'Look.', to: [{ stage: 'end' }] } } }, STORED);
  if (!p.ok) throw new Error(p.problem);
  return p.workflow;
};
const hourly: FactoryInput = { id: 'hourly', factory: 'shop', name: 'Hourly', on: true, pin: { workflow: 'w1', project: null }, at: 1, spec: { kind: 'schedule', schedule: { rule: 'FREQ=HOURLY', zone: 'UTC', from: '2026-01-01T00:00' }, text: 'Look.' } as FactoryInput['spec'] };

async function schedule(desk: Desk, on: string[]): Promise<void> {
  const at = Date.now();
  const by = desk.id();
  await desk.workspace.workflows.change((b) => ({ book: bookWithInputSwitch(bookWithWorkflow(b, 'w1', { at, by }, nightly(on), at, 'shop'), 'schedule', true, at), answer: undefined }));
  await desk.workspace.factories.change((b) => ({ book: bookWithInput(bookWithNewFactory(b, 'shop', { at, by }, { name: 'Shop', projects: ['example.com/app'] }, at), hourly, at), answer: undefined }));
}
const inputs = (desk: Desk, connect: KestrelConnect) => startWorkflowInputs(desk.workspace, desk.runtime, connect, []);
const named = async (desk: Desk) => workflowOf(await desk.workspace.workflows.book(), 'w1')!;
const jobs = async (desk: Desk) => jobsOf(await desk.workspace.jobs.book());

it('knows a renamed computer only by its old name after a restart, and says the list is not read', async () => {
  const { laptop, mini, quiesce } = await account();
  await until(() => laptop.desk.namedComputers().state === 'read' && laptop.desk.namedComputers().computers.length === 2, 'the list is read');
  await laptop.desk.renameDevice(mini.id(), 'Build box');
  await quiesce();
  expect(laptop.desk.namedComputers()).toEqual({ state: 'read', here: laptop.id(), computers: [{ id: laptop.id(), name: 'MacBook Pro' }, { id: mini.id(), name: 'Build box' }] });

  const again = await laptop.restartOffline();
  expect(again.otherComputers()).toEqual([{ id: mini.id(), name: 'Mac mini' }]);
  expect(again.namedComputers().state).toBe('unread');
});

it('keeps a schedule for a computer renamed since over that restart, by whatever name its workflow was saved', async () => {
  const { laptop, mini, quiesce } = await account();
  await laptop.desk.renameDevice(mini.id(), 'Build box');
  await until(() => laptop.desk.namedComputers().state === 'read', 'the list is read');
  const first = inputs(laptop, laptop.desk);
  await schedule(laptop, ['Build box']);
  await quiesce();
  // Moved to the id at the same version, and the job made for that computer.
  expect(await named(laptop)).toMatchObject({ version: 1, def: { on: [mini.id()] } });
  const [job] = await jobs(laptop);
  expect(job).toMatchObject({ on: [mini.id()] });
  await first.close();

  // As an older Kestrel left it: by its name.
  await laptop.workspace.workflows.change((b, at) => ({ book: bookWithWorkflow(b, 'w1', { at, by: laptop.id() }, nightly(['Build box']), at, 'shop'), answer: undefined }));
  const again = await laptop.restartOffline();
  const second = inputs(laptop, again);
  await quiesce();
  expect((await named(laptop)).def.on).toEqual(['Build box']);
  expect(await jobs(laptop)).toEqual([job]);
  await second.close();
});
