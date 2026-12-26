import { noComputerWhy } from '@kestrel/agent-contract/computers';
import { matchProject } from '../shared/projects.ts';
import { noSuchPreset, presetNamed } from '@kestrel/agent-contract';
import { ServiceRefusal } from '../connect/link/service.ts';
import { JobVerdicts } from '../connect/link/job-expectations.ts';
import { commandPasses, preflight, type PreflightOptions } from './preflight.ts';
import { compactsBeforeRun, jobPermission, LOCAL_JOB_MACHINE, jobOf, jobsOf, jobStays, type Job } from '@kestrel/factories';
import { Runner, realTimers, type Timers } from '../background/runner.ts';
import type { KestrelConnect } from '../connect/link/connect.ts';
import { keptJobProjects } from '../connect/link/jobs-sync.ts';
import { Refused } from '@kestrel/agent-contract/core';
import { catchUpWindow, startedByHand, type JobOccurrence } from '@kestrel/agent-contract/workflows';
import { isFailureNote } from '@kestrel/agent-contract/core';
import type { SessionRuntime } from '../runtime.ts';
import { chosenFolder } from '../runtime/projects.ts';
import type { Workspace } from '../workspace.ts';
import { JobSkipped, JobsScheduler } from './scheduler.ts';
import { scheduleArrival } from '../workflows/inputs/schedule.ts';
import type { Arrival } from '@kestrel/agent-contract/workflows';
import { JobsService } from './service.ts';

/** A workflow's scheduled run: its run started through the intake, which this run's claim already covers. */
async function startScheduledRun(runtime: SessionRuntime, arrival: Arrival): Promise<void> {
  if (!runtime.workflowIntake) throw new Refused('Factories are not ready on this computer yet.');
  const answer = await runtime.workflowIntake.take(arrival, { claimed: true });
  if (answer.taken === 'started' || answer.taken === 'collected' || answer.taken === 'done') return;
  throw new Refused(answer.why);
}

/** The wait before the verdicts are read again after a read that failed, doubled each time up to the most. */
const VERDICTS_AGAIN_MS = 30_000;
const VERDICTS_AGAIN_MAX_MS = 10 * 60_000;

/** As long as a reused session's compaction is waited for before the run starts fresh instead. */
const COMPACT_WAIT_MS = 5 * 60_000;
/** How long before a run's catch-up window ends its hold is given up, so the run still starts inside the window. */
const HOLD_MARGIN_MS = 30_000;

type ConnectForJobs = Pick<KestrelConnect, 'deviceIdHere' | 'currentKeptOff' | 'onChange' | 'jobExpectations' | 'onJobNotice' | 'jobComputerName'> & Partial<Pick<KestrelConnect, 'otherComputers' | 'namedComputers'>>;

export function startJobs(workspace: Workspace, runtime: SessionRuntime, connect: ConnectForJobs, enabled: boolean, host: Pick<PreflightOptions, 'hostKind' | 'hostPlatform' | 'clones'>, timers: Timers = realTimers) {
  const service = new JobsService(workspace.jobs, () => connect.deviceIdHere() ?? LOCAL_JOB_MACHINE, () => timers.now(), async (key) => {
    const state = await workspace.view();
    const project = state.projects.find(({ id }) => id === key);
    const folder = project && chosenFolder(project, null);
    return project?.elsewhere?.repos[0] ?? (folder?.isGit ? (await workspace.repos.ofFolder(folder.path))[0] ?? key : key);
  });
  service.projectNames = async () => {
    const { projects } = await workspace.view();
    const names = new Map<string, string>();
    for (const project of projects) {
      names.set(project.id, project.name);
      const folder = chosenFolder(project, null);
      const repos = project.elsewhere?.repos ?? (folder?.isGit ? await workspace.repos.ofFolder(folder.path) : []);
      for (const repo of repos) names.set(repo, project.name);
    }
    return names;
  };
  service.resolveProject = async (given) => {
    const match = matchProject(given, (await workspace.view()).projects);
    if ('error' in match) throw new Refused(match.error);
    const { project, folder } = match;
    return project.elsewhere?.repos[0] ?? (folder?.isGit ? (await workspace.repos.ofFolder(folder.path))[0] : undefined) ?? project.id;
  };
  service.resolvePreset = async (given) => {
    const { presets } = await runtime.whoDoesWhat.current();
    const found = presetNamed(presets, given);
    if (!found) throw new Refused(noSuchPreset(given, presets));
    return found.id;
  };
  service.computers = () => {
    const here = connect.deviceIdHere() ?? LOCAL_JOB_MACHINE;
    return [{ id: here, name: connect.jobComputerName(here) }, ...(connect.otherComputers?.() ?? [])];
  };
  service.accountComputers = () => {
    const named = connect.namedComputers?.();
    return named && named.state !== 'none' ? named : { state: 'read', here: service.here(), computers: service.computers() };
  };
  runtime.jobActions = service;
  const keptOff = async () => keptJobProjects(workspace, await connect.currentKeptOff());
  service.privateJob = async (job) => jobStays(job, { keptOff: await keptOff(), me: connect.deviceIdHere() ?? LOCAL_JOB_MACHINE });
  if (!enabled) return { service, close: async () => {} };
  const claims = connect.jobExpectations(() => timers.now());
  const verdicts = new JobVerdicts(claims, timers.now);
  service.verdict = (job, occurrence) => verdicts.get(job, occurrence);
  service.arrivalVerdict = (workflow, arrival) => verdicts.getArrival(workflow, arrival);
  service.computerName = (id) => connect.jobComputerName(id);
  const inspect = async (job: Job, remote = false) => preflight(workspace, runtime, job, {
    ...host, remote, computer: connect.deviceIdHere(),
    name: connect.jobComputerName(connect.deviceIdHere() ?? LOCAL_JOB_MACHINE),
    keptOff: await connect.currentKeptOff(),
  });
  /**
   * The session this job's last scheduled run left on this computer, when a run may go on in it: still here and not
   * archived, the same agent, its worktree kept, and not at work or waiting on an answer. Null starts a new one.
   */
  const lastSession = async (job: Job, agent: string): Promise<string | null> => {
    const here = connect.deviceIdHere() ?? LOCAL_JOB_MACHINE;
    const live = new Map((await workspace.state()).sessions.map((session) => [session.id, session]));
    for (const run of job.runs) {
      // Runs that never had a session of their own here do not count: one started by hand, another computer's, a skip, a failed pre-flight.
      if (startedByHand(run.occurrence) || !run.claim || (run.claim.by !== here && run.claim.by !== LOCAL_JOB_MACHINE) ||
          run.end?.outcome === 'skipped' || run.end?.outcome === 'preflight') continue;
      // The newest one decides: when its session is gone (archived), at work or another agent's, the run starts fresh; an older run's session is never gone back to.
      const session = live.get(run.claim.session);
      return session && session.agent === agent && !session.worktreeDiscarded && session.state !== 'running' && session.state !== 'attention' ? session.id : null;
    }
    return null;
  };
  /** A reused session being compacted ahead of a run, by job: which occurrence it is for, until when it is waited for, and how it went. */
  const rooms = new Map<string, { occ: string; session: string; until: number; answer?: boolean }>();
  /**
   * Whether a due run may be claimed yet (`JobsScheduler`'s `ready`). A run that goes on in the last one's session first
   * needs room there: when that conversation's window is `REUSE_COMPACT_AT` full it is compacted, as the user's Compact
   * does, and the run is held, unclaimed, until that turn ends or `COMPACT_WAIT_MS` passes. An agent that does not say
   * how full its window is is left to its own compaction. Nothing here waits: it starts the compaction and answers.
   */
  const ready = async (job: Job, occ: JobOccurrence): Promise<{ until: number } | null> => {
    if (!job.def.reuseSession) return null;
    const room = rooms.get(job.id);
    if (room?.occ === occ.id) {
      if (room.answer !== undefined) return null;
      const session = (await workspace.state()).sessions.find((row) => row.id === room.session);
      if (session?.state === 'running' && timers.now() < room.until) return { until: room.until };
      // Compacted, or not in time, or it failed: the run goes on there only in the first case (`prepare`).
      room.answer = session?.state === 'done' && !isFailureNote(session.note);
      // A compaction given up on is stopped, as the user's Stop would: it is not left at work beside the run that starts fresh.
      if (session?.state === 'running') await runtime.stop(room.session).catch(() => undefined);
      return null;
    }
    rooms.delete(job.id);
    const agent = (job.def.preset ? (await runtime.whoDoesWhat.current()).presets.find((preset) => preset.id === job.def.preset) : job.def)?.agent;
    const last = agent ? await lastSession(job, agent) : null;
    if (!last || !compactsBeforeRun(await runtime.contextUsage(last).catch(() => null))) return null;
    // Never held past its catch-up window, less a margin: a compaction that is not done by then leaves the run to start fresh, in time, instead of being missed.
    const until = Math.min(timers.now() + COMPACT_WAIT_MS, occ.at + catchUpWindow(job.schedule, occ.at) - HOLD_MARGIN_MS);
    // No time left to wait in (a run caught up at the very end of its window): nothing is compacted, and the run starts fresh.
    if (until <= timers.now()) {
      rooms.set(job.id, { occ: occ.id, session: last, until, answer: false });
      return null;
    }
    try {
      await runtime.compact(last);
    } catch {
      rooms.set(job.id, { occ: occ.id, session: last, until: 0, answer: false });
      return null;
    }
    rooms.set(job.id, { occ: occ.id, session: last, until });
    return { until };
  };
  const scheduler = new JobsScheduler({
    book: workspace.jobs,
    registry: workspace.background,
    timers, claims, generation: () => claims.link()?.key.generation ?? null,
    machine: () => {
      const id = connect.deviceIdHere();
      return { id: id ?? LOCAL_JOB_MACHINE, account: id !== null };
    },
    keptOff,
    sessions: async () => {
      const state = await workspace.state();
      return [...state.sessions, ...state.archived.sessions];
    },
    ready,
    turn: (on, me) => runtime.loadRouting.turn(on, me),
    nobody: {
      why: (on) => noComputerWhy(on, service.accountComputers()),
      told: async (job, occ, why) => {
        const arrival = scheduleArrival(job, occ);
        if (arrival) await runtime.workflowIntake?.couldNotStart(arrival, why);
      },
    },
    prepare: async (job, occ, id, privateRun) => {
      // A workflow's schedule (workflows/inputs/schedule.ts): its run starts the workflow's run, already claimed here.
      const arrival = scheduleArrival(job, occ);
      if (arrival) {
        const input = (await runtime.factories.withInputs(arrival.factory))?.inputs.find((input) => input.id === arrival.input);
        return { start: () => startScheduledRun(runtime, arrival), settled: {
          outcome: 'ok', summary: input?.collect ? 'The arrival was collected.' : 'Its run started.',
        } };
      }
      let checked = await inspect(job);
      // Run now and a test are the user asking for it now: they never skip, and start in a session of their own.
      const scheduled = !startedByHand(occ.id);
      const decides = scheduled ? job.def.skipUnless ?? null : null;
      if (checked.clone && (job.def.check || decides) && checked.lines.every((line) => line.ok)) {
        await checked.clone.project();
        checked = await inspect(job);
      }
      const { lines, model, project, folder, clone } = checked;
      const failed = lines.filter((line) => !line.ok);
      if (failed.length || !model?.agent) throw new Refused(failed.map((line) => line.detail).join('\n'));
      const agent = model.agent;
      if (decides && folder && !(await commandPasses(decides, folder.path, checked.env))) throw new JobSkipped();
      const mark = { job: job.id, occurrence: occ.id, ...(privateRun ? { private: true as const } : {}) };
      const settings = { permission: jobPermission(job.def), dispatchedTimeoutMinutes: job.def.timeoutMinutes };
      // The job's model as it is now, for a session that goes on from an earlier run too: a change of the job's model, effort or preset takes effect at its next run.
      const speed = 'effort' in model ? { effort: model.effort ?? '', fast: model.fast === true } : {};
      // A conversation that was too full and could not be compacted in time (`ready`) starts the run fresh.
      const room = rooms.get(job.id);
      const full = room?.occ === occ.id && room.answer === false;
      if (room?.occ === occ.id) rooms.delete(job.id);
      const previous = scheduled && job.def.reuseSession && !full ? await lastSession(job, agent) : null;
      // The run goes on where the last one left off: the same conversation, the job's prompt as its next message, Kestrel's words and not the user's.
      if (previous) return { session: previous, start: async () => {
        await workspace.setJobRun(previous, mark);
        // Kestrel's words in the user's place, and the turn is the job's, not the user's: only then may it report (`JobsScheduler.report`).
        await runtime.reply(previous, job.def.prompt, { ...settings, model: model.model ?? '', ...speed }, { autopilot: true, relay: true });
      } };
      return { start: () => runtime.start({
        id, agent, projectId: clone ? null : project!.id, folderId: folder?.id ?? null,
        ...(clone ? { clone } : {}), title: job.def.name, prompt: job.def.prompt, model: model.model,
        ...settings,
        ...speed,
        jobRun: mark,
      }) };
    },
    stop: (id) => runtime.stop(id),
    onSessionsChange: (kick) => workspace.onChange(kick),
    changed: () => service.refresh(),
  });
  runtime.jobs = scheduler;
  service.room = (job) => scheduler.roomOf(job);
  /** How many reads failed one after another: the first is logged, and each is tried again after a longer wait. */
  let failedReads = 0;
  const reader: Runner = new Runner({
    name: 'job verdicts', failure: 'could not read job verdicts', registry: workspace.background, timers,
    pass: async () => {
      try {
        await verdicts.read();
      } catch (error) {
        // Releases before expectations respond 404 on this otherwise valid account route.
        if (!(error instanceof ServiceRefusal && error.status === 404)) {
          // What was read before still stands; nothing else would ask again until the next change is announced.
          reader.later(Math.min(VERDICTS_AGAIN_MAX_MS, VERDICTS_AGAIN_MS * 2 ** failedReads), undefined, { retry: true });
          if (failedReads++ === 0) throw error;
          return;
        }
        scheduler.kick();
        return;
      }
      failedReads = 0;
      const link = claims.link();
      if (link) {
        const off = await keptJobProjects(workspace, await connect.currentKeptOff());
        for (const job of jobsOf(await workspace.jobs.book())) {
          if (jobStays(job, { keptOff: off, me: link.device })) continue;
          for (const run of job.runs) {
            if (!run.end || run.claim?.by !== link.device || ['missed', 'timed-out'].includes(run.end.outcome)) continue;
            const verdict = verdicts.get(job.id, run.occurrence);
            const occ = { id: run.occurrence, at: run.claim.at };
            const heldHere = verdict?.state === 'held' && verdict.holder === link.device;
            const mayFile = !verdict && job.on.length === 1 && !startedByHand(run.occurrence) &&
              run.end.at >= timers.now() - 30 * 86_400_000;
            if (heldHere || (mayFile && await claims.claim(occ, job) === 'yours')) {
              await claims.report(occ, run.end.outcome, run.end.summary, job);
            }
          }
        }
      }
      service.refresh();
      scheduler.kick();
    },
  });
  const offNotice = connect.onJobNotice(() => { void reader.run(); });
  void reader.run();
  const getJob = async (id: string) => {
    const job = jobOf(await workspace.jobs.book(), id);
    if (!job) throw new Refused('This job no longer exists.');
    return job;
  };
  service.preflightHere = async (id, remote) => {
    const job = await getJob(id);
    if (remote && await service.privateJob!(job)) throw new Refused('This job stays on its own computer.');
    return (await inspect(job, remote)).lines;
  };
  service.runHere = async (id, runId, remote) => {
    if (remote && await service.privateJob!(await getJob(id))) throw new Refused('This job stays on its own computer.');
    return scheduler.testRun(id, runId);
  };
  service.perform = (machine, op, args) => runtime.held.perform(op, args as never, { at: machine, timeoutMs: op === 'job.preflight' ? 30_000 : 60_000 });
  const off = connect.onChange(() => { scheduler.kick(); service.refresh(); });
  return { service, close: async () => { off(); offNotice(); await reader.close(); await scheduler.close(); } };
}
