// Where the factories' inputs start (Factories design, sections 7 and 16): the intake (one computer takes what arrived),
// the schedules kept as jobs, and the sources that watch for arrivals, each asked only while its kind is switched on
// (workflows/inputs/sources.ts). Called once, where Kestrel Connect starts (start-server.ts).
import type { KestrelConnect } from '../../connect/link/connect.ts';
import { keptJobProjects } from '../../connect/link/jobs-sync.ts';
import type { SessionRuntime } from '../../runtime.ts';
import { LOCAL_RUN_MACHINE } from '../../shared/account-runs.ts';
import type { Workspace } from '../../workspace.ts';
import { Runner } from '../../background/runner.ts';
import { factoryWorkOf, type ArrivalVerdict, type FactoryComputer } from '@kestrel/factories';
import { computersById, computerWords, type AccountComputers } from '@kestrel/agent-contract/computers';
import { onComputersChange, WorkflowComputers } from '../computers.ts';
import { Intake } from './intake.ts';
import { missedArrivals } from './missed.ts';
import { FactorySchedules } from './schedule.ts';
import { InputSources, type InputSource } from './sources.ts';

type ConnectForInputs = Pick<KestrelConnect, 'deviceIdHere' | 'currentKeptOff' | 'jobExpectations' | 'jobComputerName' | 'otherComputers' | 'namedComputers' | 'onChange'>;

export interface WorkflowInputsHere {
  intake: Intake;
  sources: InputSources;
  /** What nobody took before a restart is listed again: waited for before a window is let in, so none is told twice. */
  ready: Promise<void>;
  close(): Promise<void>;
}

export interface WorkflowInputsOptions {
  /** This computer's "Takes factory work" (factory-work.ts). */
  takesWork: () => boolean | Promise<boolean>;
  /** The service's verdicts on arrivals, read with the jobs' (jobs/start.ts); absent with no account work. */
  verdicts?: { arrival(workflow: string, key: string): ArrivalVerdict | undefined; onChange(listener: () => void): () => void };
  now?: () => number;
}

export function startWorkflowInputs(workspace: Workspace, runtime: SessionRuntime, connect: ConnectForInputs, sources: readonly InputSource[], opts: WorkflowInputsOptions = { takesWork: () => true }): WorkflowInputsHere {
  const now = opts.now ?? Date.now;
  const here = () => connect.deviceIdHere() ?? LOCAL_RUN_MACHINE;
  const claims = connect.jobExpectations(now);
  const keptOff = async () => keptJobProjects(workspace, await connect.currentKeptOff());
  const others = () => connect.otherComputers();
  const computers = (): AccountComputers => connect.namedComputers();
  const listeners = new Set<() => void>();
  const onComputers = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const offComputers = onComputersChange(computers, (listener) => connect.onChange(listener), () => listeners.forEach((listener) => listener()));
  runtime.workflows.computers = computers;
  onComputers(() => runtime.workflows.computersChanged());
  runtime.workflows.computersChanged();
  const byId = new WorkflowComputers({ workflows: workspace.workflows, computers, onComputers, registry: workspace.background });
  const intake = new Intake({
    factory: (id) => runtime.factories.withInputs(id),
    workflows: runtime.workflows,
    store: workspace.factoryStore,
    storeLocation: (factory) => runtime.factoryStoreLocation(factory),
    arrivals: workspace.arrivals,
    runner: runtime.workflowRunner,
    machine: () => ({ id: here(), account: connect.deviceIdHere() !== null, names: [connect.jobComputerName(here())] }),
    claims: () => (claims.link() ? claims : null),
    keptOff,
    // Factories switched off (shared/factories-switch.ts): this computer takes nothing.
    takesWork: async () => runtime.agentBook.switch.on && (await opts.takesWork()),
    runsOf: async (arrival) => (await workspace.runs.list()).filter((run) => run.input.arrival === arrival).map((run) => run.id),
    kept: workspace.settings,
    turn: (on) => runtime.loadRouting.turn(computersById(on, computers()), here()),
    computerWords: (on) => computerWords(on, computers()),
    now,
  });
  runtime.workflowIntake = intake;
  const schedules = new FactorySchedules({ factories: workspace.factories, workflows: workspace.workflows, jobs: workspace.jobs, registry: workspace.background, computers, onComputers, switches: async () => { await runtime.agentBook.switch.whenRead(); return runtime.workflows.switches(); }, onSwitch: (listener) => runtime.agentBook.switch.onChange(listener) });
  const reader = {
    inputs: () => runtime.factories.allInputs(),
    switches: () => runtime.workflows.switches(),
    onChange: (listener: () => void) => {
      const offs = [workspace.factories.onChange(listener), workspace.workflows.onChange(listener), runtime.agentBook.switch.onChange(listener)];
      return () => offs.forEach((off) => off());
    },
  };
  const watched = new InputSources({ reader, intake, sources, registry: workspace.background, now, looked: (noRoom) => {
    runtime.workflows.setNoRoom(noRoom);
    // One the service has no room for has no verdict to wait for: the end of its time is seen here.
    void missed?.run();
  } });
  // Nobody took it: looked at again whenever the verdicts were read (missed.ts).
  const verdicts = opts.verdicts;
  const accountComputers = async (): Promise<FactoryComputer[]> => {
    const offers = await workspace.accountOffers.view();
    return [{ id: here(), name: connect.jobComputerName(here()), takes: await opts.takesWork() }, ...others().map((c) => ({ ...c, takes: factoryWorkOf(offers[c.id]?.offers) }))];
  };
  const missed: Runner | null = verdicts
    ? new Runner({
        name: 'workflow arrivals nobody took', failure: 'could not look at what nobody took', registry: workspace.background,
        pass: async () => runtime.workflows.setMissed(await missedArrivals({
          watched: () => intake.watched(), verdict: (f, k) => verdicts.arrival(f, k),
          factories: async () => (await runtime.factories.own()).map((f) => ({ id: f.id, name: f.name })), arrivals: () => workspace.arrivals.list(),
          computers: accountComputers, nameOf: (id) => connect.jobComputerName(id), now,
        })),
      })
    : null;
  const offVerdicts = verdicts && missed ? verdicts.onChange(() => void missed.run()) : () => undefined;
  return {
    intake,
    sources: watched,
    ready: missed?.run() ?? Promise.resolve(),
    close: async () => {
      offVerdicts();
      offComputers();
      await missed?.close();
      await byId.close();
      await schedules.close();
      await watched.close();
      runtime.workflowIntake = null;
    },
  };
}
