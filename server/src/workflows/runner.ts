import type { RunNote } from '@kestrel/agent-contract/sessions';
import { endedFailed, FAILED_RUN_DAYS_DEFAULT, failedEndStage, failedFinish, failedRunKeptUntil, keepsForRetry, quietFinish, startsLikeInput } from '@kestrel/agent-contract/workflows';
import { cardSourceOf, checkStageCard, composedReportNotes, type StoredCard } from '@kestrel/agent-contract/factories';
// The workflow runner (Factories design, section 6): it only carries out what `workflowStep` (shared/workflow-run.ts)
// decides. Every event goes through one queue drained by one background runner (background/runner.ts), so two events
// for a run never interleave and a test waits it out with `quiesce()`. Events of different runs do not wait for each
// other, so a person's answer to one is not held up while another run's worktree is made; runs that share a lead, and so
// its worktree, still go one at a time (workflows/run-lanes.ts). Only this computer's own runs are moved here; another
// computer's are read, never written.
//
// - A role or agent stage is a session started as `delegate` starts one, a delegate child of the run's lead
//   (`WorkflowHost.startStage`); `same`, and a stage entered again, send a turn to that session instead.
// - A stage's `stage_report` is held until its turn ends, so the next stage never starts while it still works.
// - A command runs in the lead's worktree with the stage's time limit, outside the queue; its exit is an event.
// - A gate is a card in the lead's conversation (workflows/gate-kind.ts); its answer is an event.
// - Time is checked on every pass; a pass is asked for at the next deadline.
// - After a restart (`boot`), a stage whose turn ended while Kestrel was away is a turn without a report, and a command
//   that was cut off runs again.
// - A stage that asks (Factories design, section 15, "A stage that asks"): when a stage's turn ends without a report
//   while its session waits on the user (`WorkflowHost.askOf`: the one rule, shared/stage-asks.ts), or a card of its own
//   waits mid-turn (`asking`), the run waits on the user there; its next turn (`turnStarted`) is the answer. A design
//   stage's turn shows its design card (`WorkflowHost.showDesign`, the design reviews' own path) and waits on it; a verify
//   stage's claims go on the verify card (`WorkflowHost.showClaims`), and a failure the stage has no way for waits on the
//   user's choice there. A card put away is `declined`: the run is paused at the stage.
// - An action stage is carried out by the module given for it (`useActions`: the pull request workflow's, and the request actions in any other workflow's run), in a
//   pass of its own (`factory-actions`) that the module's world nudges: every run it handles is looked at once a
//   pass, in its order, and what came of it is sent back as an event through the same queue. A run no module
//   handles stops at an action stage with the reason.
// - Every step is read and written in one transaction (`Runs.change`), so a write made meanwhile by anyone else is
//   never lost; a module may add its own bookkeeping to what is written (`written`).
import { randomBytes } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clearCommandScratch, writeCommandFiles } from './command-files.ts';
import { commandInputOf } from '@kestrel/agent-contract/workflows';
import { ARTIFACTS_FOLDER, artifactsUnavailable, type PinnedArtifact } from '@kestrel/agent-contract/workflows';
import { COMMAND_INPUT_ENV } from '@kestrel/agent-contract/workflows';
import { redactSecrets } from '@kestrel/agent-contract/workflows';
import { spendOf, withTrySpend, type SessionSpend, type StageRan, type StageSpend } from '@kestrel/agent-contract/workflows';
import { unsupportedAction } from '@kestrel/code-review';
import { FACTORIES_OFF } from '@kestrel/factories';
import { Refused } from '@kestrel/agent-contract/core';
import { notHeldHere } from '@kestrel/agent-contract/core';
import type { Background, Settles } from '../background/registry.ts';
import { Runner } from '../background/runner.ts';
import { builderOf, workflowStep, newRun, type RunInput, nextTimeout, REPORT_OUTCOMES, sessionOfStage, SUMMARY_MAX, EVIDENCE_MAX, checkHeadline, type StageReport, type Run, type RunAct, type RunEvent } from '@kestrel/agent-contract/workflows';
import { computerWords } from '@kestrel/agent-contract/computers';
import { workflowRunsOn, isSessionStage, stageKind, type FactoryCall, type WorkflowStage, type StageDoes, type WorkflowCall } from '@kestrel/agent-contract/workflows';
import { stageNotRunningRefusal } from '@kestrel/agent-contract/factories';
import type { FactoryRequests } from '../factories/requests.ts';
import { CHAIN_DEPTH_MAX, CHAIN_LIVE_MAX, chainDepthOf, chainFrom, chainOf, chainText, chainTooDeep, chainTooMany } from '@kestrel/agent-contract/workflows';
import { ChainActions } from './chain.ts';
import { attemptOf, failedSteps, isSuperseded, passWayOf } from '@kestrel/agent-contract/workflows';
import { failWay, KESTREL_ROUTES, openWays, passAmong, passThrough, routedByOutputs } from '@kestrel/agent-contract/workflows';
import { checkOutputs, filledEnv, OUTPUT_FILE_MAX, readOutputFile } from '@kestrel/agent-contract/workflows';
import { checkAnswers, type Answers } from '@kestrel/agent-contract/workflows';
import { runIsMine } from '../shared/account-runs.ts';
import { forPerson } from '@kestrel/agent-host/commands';
import { READ_AGAIN_MS, RunLanes } from './run-lanes.ts';
import { boundedArrival, defForArrival, type Arrival, type ArrivalValue, type SwitchedInputKind } from '@kestrel/agent-contract/workflows';
import type { WorkflowsService } from './service.ts';
import { PR_WORKFLOW_ID } from '@kestrel/agent-contract/reviews';
import type { DesignShot } from '@kestrel/agent-contract/reviews';
import { hasStepCards, textSourceOf } from './step-actions.ts';
import { leadTitleOf, runNameOf, runTitleOf, titledRun, wantsTitle } from './run-title.ts';
import { runLinkLine } from './run-link.ts';

function arrivalOf(input: RunInput) {
  const { arrival, arrivalAt, sourceName } = input;
  return {
    ...(arrival === undefined ? {} : { arrival }),
    ...(arrivalAt === undefined ? {} : { arrivalAt }),
    ...(sourceName === undefined ? {} : { sourceName }),
  };
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** What a command's output adds to its stage's line. */
const OUTPUT_KEPT = 1_500;
/** How much of a command's report file is read; the engine keeps at most `SUMMARY_MAX` characters of it. */
const REPORT_READ_MAX = 16_384;

/** What a verify stage handed over with `verify_report`, as the runner reads it (verify-reports.ts `take`). */
/** The session that asked for a run (`run.start` with a lead), and the computer that holds it when that is not this one. */
export interface RunLedBy {
  session: string;
  machine?: string;
  orchestrator?: string;
}

export interface HandedClaims {
  claims: { claim: string; result: string; note: string; shots?: DesignShot[] }[];
  summary: string;
}

/** What the runner asks of the rest of Kestrel. */
export interface WorkflowHost {
  now(): number;
  /**
   * A few-word title for what a run was asked to do, from the title providers, as a session's is (runtime/titling.ts
   * `titleOfText`); null when none answers. Absent: a run is named by its text's first line.
   */
  titleRun?(text: string): Promise<string | null>;
  /** Renames a session only while its title is still `from` (workspace `retitleSession`); false when it was not renamed. */
  retitleSession?(sessionId: string, from: string, to: string): Promise<boolean>;
  /**
   * A run a workflow stage of `parent` started (workflows/chain.ts), recorded as an arrival of its own source in the
   * factory (factories/foreman.ts `fromWorkflow`). Optional: a host with no arrivals records nothing.
   */
  chained?(parent: Run, stage: string, child: Run): Promise<void>;
  /** This computer's id on the account (`local` before it has one). */
  machine(): string;
  /** The session a run starts from: its project, and whether it may run one (refused with the reason). */
  leadOf(sessionId: string): Promise<{ orchestrator?: string; project: string | null; repositories: readonly string[] }>;
  /**
   * A stage's session, started as `delegate` starts one, a delegate child of the lead, with no card. `started` is called
   * with its id as soon as it exists, before its first turn can end. Refused with the reason.
   */
  /** `factory`: the run's, which the stage's agent is looked for in (shared/account-factories.ts `whoDoes`). */
  /** `project`: the project the stage works in when it is not the lead's (a run the foreman routed to another project). */
  /** `preset`: the stage's "Runs on" preset (shared/workflow.ts `WorkflowStage.preset`), used when it can run on this computer. */
  startStage(leadId: string, stage: { does: StageDoes; brief: string; title: string; auto?: boolean; factory?: string | null; project?: string | null; preset?: string }, started: (id: string) => void): Promise<string>;
  /**
   * The first stage of a run an input started: a session of its own in the project, in Auto or read-only, which is
   * the run's lead. `started` is called with its id as soon as it exists. Refused with the reason.
   */
  startLead(project: string, stage: { does: StageDoes; brief: string; title: string; readOnly: boolean; factory?: string | null; preset?: string }, started: (id: string) => void): Promise<string>;
  /** The project here that holds a repository, by its key: its id, or null when there is none on this computer. */
  projectFor(repository: string): Promise<string | null>;
  /** A turn for a stage's session that exists. */
  sendTurn(sessionId: string, text: string): Promise<void>;
  /** Stop a stage's turn under way, saying why. */
  stopTurn(sessionId: string, reason: string): Promise<void>;
  /** Whether the session's turn is under way now. */
  working(sessionId: string): boolean;
  /**
   * What a stage's session runs on (its coding agent, model and effort) and what it reported spending so far, or null
   * when this computer does not know the session (shared/stage-ran.ts). Absent: no stage records what it ran on.
   */
  stageRan?(sessionId: string): Promise<{ ran: StageRan; usage: SessionSpend | null } | null>;
  /**
   * Holds the worktree the lead works in through one step (start, command launch, result delivery), so the clean-up
   * cannot take it in between; resolves once a removal of it under way has finished. The release is called once.
   */
  holdWorktree?(leadId: string): Promise<() => void>;
  /**
   * Prepare the run's lead before publishing a stage that needs its workspace. A lead made for the run comes with the
   * hold on its worktree (`holdWorktree`), taken before the worktree exists; the step releases it once the run is stored
   * with that lead, from when the stored run keeps the worktree. `created` says the lead is a new session made here and
   * the title it was given, so a generated run title renames only that one (`titleLater`), never a reused session.
   */
  prepareLead?(run: Run): Promise<{ lead: string; release?: () => void; created?: { title: string } }>;
  /** Only the sessions created for this run. */
  archiveRunSessions?(run: Run): Promise<void>;
  /** Release an idle, automatically prepared checkout once its last run ends. */
  finishScheduledWorkspace?(lead: string, runs: Run[]): Promise<'done' | 'kept'>;
  /** The account's days a failed scheduled run keeps its worktree, for a workflow that does not say (`Infinity`: until somebody removes it); the default when absent. */
  failedRunDays?(): Promise<number>;
  /** A scheduled run's findings artifact, kept when it ends as failed whether or not its workspace is kept. */
  saveFindings?(run: Run): Promise<void>;
  /** Where a command stage runs, or null when the lead has no working folder. */
  folderOf(leadId: string): Promise<string | null>;
  commandScratch?: string;
  commandContext?(run: Run): Promise<{ project: string; source: { name: string; at: number } | null }>;
  /** True when a command may start now; while a restart is about to happen, resolves true once it did not, false when this server is stopping. Absent: always. */
  mayStart?(): true | Promise<boolean>;
  /** `secrets` (environment variable → value, also in `vars`) are blanked from the output as printed, before it is cut. */
  runCommand(cwd: string, command: string, timeoutMs: number, vars: Record<string, string>, signal: AbortSignal, secrets?: Record<string, string>): Promise<{ code: number; output: string; synthetic?: boolean }>;
  /**
   * The values of a command stage's Vault secrets (environment variable → value), read on this computer for the run's
   * project; refused with the reason when one cannot be read. Absent where there is no Vault: such a stage is refused.
   */
  commandSecrets?(run: Run, secrets: Record<string, string>): Promise<Record<string, string>>;
  /** The version in use of every artifact the run's definition names, by name: written on the run when it starts. */
  pinArtifacts?(run: Run): Promise<Record<string, PinnedArtifact>>;
  /**
   * Writes a command stage's artifacts, at the run's versions, into `folder` (executable when may be run), fetching from
   * Kestrel Connect what this computer lacks; refused, naming the artifact and the computer, when one cannot be supplied.
   */
  commandArtifacts?(run: Run, names: readonly string[], folder: string): Promise<void>;
  /** Raise a gate's card (its open ways and form, from the run); take down a run's open gate cards with a line. */
  raiseGate(run: Run, stage: string): Promise<void>;
  /** Raise the card asking the person for the options a run waits for before its first stage. */
  raiseOptions(run: Run): Promise<void>;
  closeGates(run: Run, line: string): Promise<void>;
  /** Take down the ticket cards a run's steps raised for a try it has since left (workflows/step-actions.ts `ticketCardStand`). */
  closeStaleStepCards?(run: Run): Promise<void>;
  /** Show the Factory Card a session stage reported (docs/designs/factory-cards.md). Absent: it is shown on the run's page only. */
  raiseReportCard?(run: Run, stage: string): Promise<void>;
  /**
   * Whether the card a waiting run asks on (its gate's, or its options') is open where it would be raised; true too when
   * it has nowhere to be raised (it is asked on the run's page). Absent: the host cannot say, and nothing is raised again.
   */
  hasAskCard?(run: Run): Promise<boolean>;
  /** Tell the lead how the run ended or why it stopped. */
  tellLead(run: Run, text: string): Promise<void>;
  /** What a verify stage handed over this turn, taken (its card is not raised: the run reads it). */
  takeClaims(sessionId: string): HandedClaims | null;
  /** Whether a stage's role is of kind verify. */
  isVerify(does: StageDoes): Promise<boolean>;
  /**
   * Whether a stage's session waits on the user now its turn ended, by the one rule (shared/stage-asks.ts): what it
   * waits for in words, or null.
   */
  deliverRunNote?(sessionId: string, note: RunNote): Promise<unknown>;
  askOf(sessionId: string): Promise<string | null>;
  /**
   * A design stage's turn ended: its design card raised as any Design part's is, when it is a Design part and
   * "Check a design before it is built on" is on. The card's words, or null when nothing waits on it.
   */
  /** The card's title, and its drawings counted (shared/design-review.ts `drawingCount`) when it shows any. */
  showDesign(sessionId: string): Promise<{ line: string; drawings?: { total: number; revised: number } } | null>;
  /**
   * A verify stage's claims on the verify card, with `authorId` as the builder its failures go to. `went`: the run
   * did not wait on it (it passed, or its failure way was taken), so the card is raised already settled with that line.
   * The card's words.
   */
  showClaims(sessionId: string, claims: HandedClaims, authorId: string | null, went: string | null): Promise<string | null>;
}

/**
 * A module that carries out action stages (Factories design, section 6), for the runs it says it handles: the
 * pull request workflow's (pull-requests/pr-actions.ts). Nothing here knows what an action does.
 */
export interface WorkflowActions {
  /** Whether it carries out this run's actions (it knows what the run must carry for them). */
  handles(run: Run): boolean;
  /**
   * One look at every run of this computer it handles, whatever its state: carry out or check the action each is
   * at, and anything else it keeps of them. What came of it goes back through `send`, which resolves with the run
   * as it then is (null when there is no such run), or rejects with the step's words.
   */
  pass(runs: readonly Run[], send: (id: string, event: RunEvent) => Promise<Run | null>): Promise<void>;
  /** What it adds to a change of one of its runs before it is written (its own bookkeeping). */
  written?(before: Run, after: Run): Run;
  /** Why one of its runs is not changed from the workflow's page or its routes, or null when it may be. */
  controlRefusal?(run: Run): string | null;
  /**
   * How a person's Stop of one of its runs is carried out, when it is its own (the pull request workflow's cancel, which
   * also hands back what the run owned). Taken before `controlRefusal`, so a run stuck where its card cannot be reached
   * can still be stopped from Factories.
   */
  stopRun?(run: Run, reason: string): Promise<void>;
}

/** `fresh`: a run not stored yet, which its first event (`started`) stores already stepped, in the one write. */
type Item = {
  run: string;
  event: RunEvent;
  fresh?: Run;
  commandSignal?: AbortSignal;
  answer?: (result: { run: Run; act: RunAct } | Error) => void;
  /** Told when it was never taken, and never will be (its start): nothing of it was done. */
  dropped?: (error: Error) => void;
  /** A person waits for it: it is taken whatever else is under way, and answered once it is stored, before what it sets going (a worktree, an agent). */
  person?: true;
} | { turn: string; failed: string | null; person?: undefined };

/** How soon an expired workspace that something stopped for now (a guest still working) is tried again. */
export const EXPIRED_RELEASE_RETRY_MS = 10 * 60 * 1000;

export const RETRY_WORKSPACE_GONE = 'This scheduled run failed and no longer keeps its worktree, so Retry stage cannot go on in it. Start the run again.';

export class WorkflowRunner {
  /** Leads `releaseExpiredWorkspaces` released (or found not its to release) in this process. */
  private readonly expiredDone = new Set<string>();
  /** Leads whose expired workspace something stopped for now: when to try again. */
  private readonly expiredRetryAt = new Map<string, number>();
  private finishing: Promise<unknown> = Promise.resolve();
  private readonly queue: Item[] = [];
  private readonly lanes = new RunLanes<Item>(this.queue, (item, runs) => this.keysOf(item, runs), (item) => this.drop(item));
  private readonly runner: Runner;
  /** Sessions that are stages of a run here: what `turnEnded` answers for at once. */
  private readonly stageSessions = new Set<string>();
  /**
   * Stage sessions started but not yet recorded on their run (the `session` event): a fast agent may report, or end
   * its turn, before that. Live only: the event is taken in the same pass that started it.
   */
  private readonly starting = new Map<string, { run: string; stage: string }>();
  /** `stage_report` calls held until the stage's turn ends, by session. */
  private readonly reports = new Map<string, { run: string; stage: string; attempt: string; report: StageReport }>();
  private scratchReady?: Promise<void>;
  private readonly commandInputs = new Map<string, { remove: () => Promise<void>; abort: AbortController }>();
  private readonly commands = new Set<Promise<void>>();
  /** New runs being given a generated title (`titleLater`). */
  private readonly titling = new Set<Promise<void>>();
  /** For each run still waiting for its generated title: the lead session made for it meanwhile and the title it got. */
  private readonly untitledLeads = new Map<string, { lead: string; title: string } | null>();
  /** The command running now for each `KESTREL_COMMAND_TOKEN`, forgotten when it exits. */
  private readonly commandTokens = new Map<string, { run: string; stage: string }>();
  private newId: () => string = () => crypto.randomUUID();
  private readonly modules: WorkflowActions[] = [];
  private readonly actions: Runner;

  constructor(
    private readonly service: WorkflowsService,
    private readonly host: WorkflowHost,
    registry: Background | null,
    newId?: () => string,
  ) {
    if (newId) this.newId = newId;
    this.runner = new Runner({ name: 'factory-workflows', failure: 'a factory workflow could not move on', pass: () => this.drain().finally(() => this.stepped(this.runner)), registry });
    const commands: Settles = {
      name: 'factory-commands',
      busy: () => this.commands.size > 0,
      settled: async () => {
        while (this.commands.size > 0) await Promise.allSettled([...this.commands]);
      },
    };
    registry?.register(commands);
    registry?.register({
      name: 'factory-run-titles',
      busy: () => this.titling.size > 0,
      settled: async () => {
        while (this.titling.size > 0) await Promise.allSettled([...this.titling]);
      },
    });
    this.actions = new Runner({ name: 'factory-actions', failure: 'a workflow action could not be carried out', pass: () => this.actionsPass().finally(() => this.stepped(this.actions)), registry });
    // A workflow stage, which starts another workflow's run: the engine's own, for every run.
    this.modules.push(new ChainActions({
      startChained: (parent, stage) => this.startChained(parent, stage),
      runOf: (id) => this.service.runs.get(id),
      sendRequest: (run, stage, words) => {
        const call = run.def.stages[stage]!.does as FactoryCall;
        if (!this.requests) throw new Refused('Requests to other factories are not wired on this computer.');
        return this.requests.send({ run, stage, session: run.lead ?? run.id, words, factory: call.factory, project: call.project ?? null, waits: call.waits });
      },
    }));
  }

  // ---- actions ---------------------------------------------------------------------------------------------------

  /** A module that carries out action stages; the function returned takes it away. */
  useActions(module: WorkflowActions): () => void {
    this.modules.push(module);
    this.nudgeActions();
    return () => {
      const at = this.modules.indexOf(module);
      if (at >= 0) this.modules.splice(at, 1);
    };
  }

  /** Something an action waits on may have changed: a pass over them soon (merged with others asked meanwhile). */
  nudgeActions(): void {
    this.actions.later(50, undefined);
  }

  /** A pass over the actions at `ms` from now, when nothing asks for one before: a retry's timer, which nothing waits for. */
  nudgeActionsIn(ms: number): void {
    this.actions.later(Math.max(0, ms), undefined, { retry: true });
  }

  /** A pass over the actions now, resolving when one that began after this call has finished. */
  actionsNow(): Promise<void> {
    return this.actions.run();
  }

  private moduleFor(run: Run): WorkflowActions | null {
    return this.modules.find((m) => m.handles(run)) ?? null;
  }

  private async actionsPass(): Promise<void> {
    if (this.modules.length === 0) return;
    const me = this.host.machine();
    const mine = (await this.service.runs.list()).filter((run) => runIsMine(run, me));
    for (const module of [...this.modules]) {
      const runs = mine.filter((run) => module.handles(run));
      if (runs.length > 0) await module.pass(runs, (id, event) => this.act(id, event));
    }
  }

  /**
   * An event for one of this computer's runs from Kestrel itself (an action module, a card of its own): taken in
   * turn like any, with no refusal for a module's run. Resolves with the run as it then is.
   */
  act(id: string, event: RunEvent): Promise<Run | null> {
    return new Promise((resolve, reject) => {
      this.queue.push({
        run: id,
        event,
        answer: (result) => {
          if (result instanceof Error) return result instanceof Refused && result.message === NO_SUCH ? resolve(null) : reject(result);
          if (result.act.type === 'tell') reject(new Refused(result.act.words));
          else resolve(result.run);
        },
      });
      void this.go();
    });
  }

  /**
   * `act` beside the queue, for ending a run of a module that nothing here starts sessions or commands for (the pull
   * request workflow): the event is one atomic write, so it needs no turn, and it never waits for another run's step
   * (a worktree being made, an agent being stopped). Whatever step of this run comes after it finds the run over.
   */
  async actAtOnce(id: string, event: RunEvent): Promise<Run | null> {
    const me = this.host.machine();
    const result = await this.service.runs.change<Run | Refused | null>(id, (run) => {
      if (!run) return { write: null, answer: null };
      if (!runIsMine(run, me)) return { write: null, answer: new Refused(notHeldHere('run')) };
      const { run: next, act } = workflowStep(run, event, this.host.now());
      if (act.type === 'tell') return { write: null, answer: new Refused(act.words) };
      if (next === run) return { write: null, answer: run };
      const written = this.moduleFor(next)?.written?.(run, next) ?? next;
      return { write: written, answer: written };
    });
    if (result instanceof Refused) throw result;
    return result;
  }

  // ---- starting --------------------------------------------------------------------------------------------------

  canRunHere(on: readonly string[], machine = this.host.machine()): boolean {
    return workflowRunsOn(on, machine, this.computerNames());
  }

  private machineFor(def: Pick<Run['def'], 'name' | 'on'>, source: 'session' | 'arrival'): string {
    const machine = this.host.machine();
    if (!this.canRunHere(def.on, machine)) {
      // A start by hand or with workflow_start goes to one of those computers first (Foreman.startByHand); what is left
      // here is a route of an arrival this computer took, which the foreman offers only from workflows that run here.
      const advice = source === 'session' ? 'Start it with workflow_start or from the factory, which start it on one of those computers.'
        : 'Choose a workflow that runs on this computer for it.';
      throw new Refused(`"${def.name}" runs on ${computerWords(def.on, this.service.computers())}, and this is not one of them. ${advice}`);
    }
    return machine;
  }

  /**
   * A run of a workflow started from a session, with what comes in and its answers to the workflow's options (checked
   * now: an unknown id or a wrong kind is refused naming the field; a required one left out is asked for on a card, as
   * is everything when `askFirst`). Refused, with the reason, before anything is stored.
   */
  async start(workflow: string, leadId: string, text: string, options?: unknown, askFirst = false): Promise<Run> {
    if (!this.factoriesOn()) throw new Refused(FACTORIES_OFF);
    const f = await this.service.named(workflow);
    if (f.id === PR_WORKFLOW_ID) throw new Refused('The pull request workflow starts from a session\'s pull request, on its card above the message box, not as a workflow is started.');
    const lead = await this.host.leadOf(leadId);
    if (f.def.project !== 'all' && !lead.repositories.includes(f.def.project)) throw new Refused(`"${f.def.name}" is for the repository ${f.def.project}, and this session's project is not.`);
    if (f.def.project === 'all' && !(await this.service.covers(f.factory, lead.repositories))) throw new Refused(`"${f.def.name}" works in the projects of its factory, and this session's project is not one of them. Add the project to the factory first.`);
    const machine = this.machineFor(f.def, 'session');
    const given = optionsGiven(f.def.options ?? [], options);
    const run = newRun({ id: this.newId(), workflow: { id: f.id, version: f.version, name: f.def.name }, inFactory: await this.service.factoryOf(f.factory), def: f.def, machine, lead: leadId, project: lead.project, input: { kind: 'session', text, session: leadId, ...(lead.orchestrator ? { orchestrator: lead.orchestrator } : {}) } }, this.host.now());
    await this.begin(run, { type: 'started', ...given, ...(askFirst ? { askFirst } : {}) });
    return (await this.service.runs.get(run.id)) ?? run;
  }

  /**
   * A run of what arrived at a factory (workflows/inputs/intake.ts), in the workflow and project its input pins or the
   * foreman chose, with what came in: its first stage's session is its lead, in Auto, never Bypass. What came through a
   * hook gets the default gate before a push, a request or a ticket change, decided now, whatever workflow it went to
   * (`defForArrival`); its notify stages send without one. The caller has made sure this computer is the one to start it. Refused, with the reason, before
   * anything is stored.
   */
  async startFromInput(arrival: Arrival, route: { workflow: string; project: string; options?: Answers }, arrivalId: string, source?: { name: string; at: number }): Promise<Run> {
    const bounded = boundedArrival(arrival);
    return this.startArrival({ factory: arrival.factory, kind: arrival.from.kind, text: bounded.text, key: bounded.key, from: bounded.from.label, data: bounded.data, id: arrivalId, source }, route, null, undefined, route.options);
  }

  /**
   * A run of an arrival the foreman routed, or the user started or moved (factories/foreman.ts): in the workflow and
   * project chosen, checked again here against the factory. `lead`: the foreman's session, whose delegate children its
   * stages are (in the route's project, so a request spanning projects makes a workstream by the delegation's rule);
   * null when its first stage is its own lead. Its stages run in Auto, never Bypass. Refused, with the reason, before
   * anything is stored.
   */
  async startArrival(arrival: { factory: string; kind: SwitchedInputKind | 'you'; text: string; title?: string; key: string; from: string; data: Record<string, ArrivalValue>; id: string; source?: { name: string; at: number } | undefined }, route: { workflow: string; project: string }, lead: string | null, movedFrom?: string, options?: unknown, askFirst = false, ledBy?: RunLedBy): Promise<Run> {
    if (!this.factoriesOn()) throw new Refused(FACTORIES_OFF);
    const f = await this.service.workflow(route.workflow);
    if (f.factory !== arrival.factory) throw new Refused(`"${f.def.name}" is not a workflow of the factory this came to.`);
    const machine = this.machineFor(f.def, 'arrival');
    if (f.def.project !== 'all' && f.def.project !== route.project) throw new Refused(`"${f.def.name}" works only in ${f.def.project}, not ${route.project}.`);
    const project = await this.host.projectFor(route.project);
    if (!project) throw new Refused(`"${f.def.name}" would work in ${route.project}, which is not a project on this computer.`);
    const kind = arrival.kind;
    // A request from another factory's run carries how deep it is (shared/factory-requests.ts): the chain bound counts across.
    const fromRun = typeof arrival.data.fromRun === 'string' ? arrival.data.fromRun : null;
    const chain = fromRun && typeof arrival.data.depth === 'number' ? { chain: { run: fromRun, stage: typeof arrival.data.fromStage === 'string' ? arrival.data.fromStage : '', workflowName: typeof arrival.data.fromWorkflow === 'string' ? arrival.data.fromWorkflow : '', depth: arrival.data.depth } } : {};
    // A request's title names the run in the Runs listing and on its page (shared/request-title.ts).
    const titleOf = arrival.title ? { title: arrival.title } : {};
    // Asked for by a session (`workflow_start` from another computer, shared/run-lead.ts): led by that session as a run
    // started here is, its definition as a session's run has it.
    const input: RunInput = ledBy
      ? { kind: 'session', text: arrival.text, ...titleOf, session: ledBy.session, ...(ledBy.machine ? { leadOn: ledBy.machine } : {}), ...(ledBy.orchestrator ? { orchestrator: ledBy.orchestrator } : {}) }
      : { kind, text: arrival.text, ...titleOf, session: null, key: arrival.key, from: arrival.from, data: arrival.data, arrival: arrival.id, ...(arrival.source ? { sourceName: arrival.source.name, arrivalAt: arrival.source.at } : {}), ...(movedFrom ? { movedFrom } : {}), ...chain };
    const given = optionsGiven(f.def.options ?? [], options);
    const run = newRun({ id: this.newId(), workflow: { id: f.id, version: f.version, name: f.def.name }, inFactory: await this.service.factoryOf(f.factory), def: ledBy ? f.def : defForArrival(f.def, kind), machine, lead: ledBy?.machine ? null : (ledBy?.session ?? lead), project, input }, this.host.now());
    await this.begin(run, { type: 'started', ...given, ...(askFirst ? { askFirst } : {}) });
    return (await this.service.runs.get(run.id)) ?? run;
  }

  /**
   * The run a workflow stage of `parent` starts (shared/workflow-chain.ts): of another workflow of the same factory, in
   * the project the stage names (else the parent's), led by the same lead, never Bypass (its stages start as the parent's
   * do), with what came into the parent and where it got to as what comes in. What came from outside keeps its source,
   * so the run gets the outside gate if the first run did (`defForArrival`). Its options are the stage's answers, and
   * one it must have that they leave out is asked for on the options card. Refused, with the reason, before anything is
   * stored: Factories off, a built-in workflow, itself, another factory's, too deep a chain, or too many runs under way.
   */
  async startChained(parent: Run, stageId: string): Promise<Run> {
    if (!this.factoriesOn()) throw new Refused(FACTORIES_OFF);
    const stage = parent.def.stages[stageId];
    if (!stage || !('workflow' in stage.does)) throw new Refused('That stage starts no workflow.');
    const call = stage.does as WorkflowCall;
    if (chainDepthOf(parent) > CHAIN_DEPTH_MAX) throw new Refused(chainTooDeep(stage.name));
    if (call.workflow === PR_WORKFLOW_ID) throw new Refused('The pull request workflow starts from a session\'s pull request, not from another workflow.');
    // By id; a definition saved where the factory's workflows were not known names it as written, so by name too.
    const f = await this.service.workflow(call.workflow).catch(() => this.service.named(call.workflow)).catch(() => {
      throw new Refused(`"${stage.name}" starts a workflow that is no longer in the factory. Change the stage to name one that is.`);
    });
    if (f.id === parent.workflow.id) throw new Refused('A workflow cannot start itself: loop back to one of its own stages instead.');
    if (!parent.inFactory || f.factory !== parent.inFactory.id) throw new Refused(`"${f.def.name}" is not a workflow of this run's factory.`);
    const runs = await this.service.runs.list();
    if (runs.filter((r) => r.inFactory?.id === f.factory && (r.state === 'running' || r.state === 'waiting' || r.state === 'paused')).length >= CHAIN_LIVE_MAX) throw new Refused(chainTooMany(stage.name));
    const project = call.project ? await this.host.projectFor(call.project) : parent.project;
    if (!project) throw new Refused(call.project ? `"${stage.name}" names ${call.project}, which is not a project on this computer.` : `"${stage.name}" has no project to start the run in: name one in the stage.`);
    if (call.project) {
      if (f.def.project !== 'all' && f.def.project !== call.project) throw new Refused(`"${f.def.name}" works only in ${f.def.project}, not ${call.project}.`);
      if (f.def.project === 'all' && !(await this.service.covers(f.factory, [call.project]))) throw new Refused(`${call.project} is not a project of the factory "${parent.inFactory.name}".`);
    } else if (f.def.project !== 'all' && parent.lead && !(await this.host.leadOf(parent.lead)).repositories.includes(f.def.project)) {
      throw new Refused(`"${f.def.name}" works only in ${f.def.project}: name it as the stage's project.`);
    }
    const chain = chainOf(parent, stageId);
    const text = chainText(parent, stage.prompt);
    const kind = parent.input.kind;
    const input: RunInput = kind === 'session'
      ? { kind: 'session', text, session: parent.input.session, chain }
      : { kind, text, session: null, key: `${parent.input.key ?? parent.id}|${parent.id}|${stageId}`, from: chainFrom(parent), data: parent.input.data ?? {}, ...arrivalOf(parent.input), chain };
    const given = optionsGiven(f.def.options ?? [], call.options);
    const run = newRun({ id: this.newId(), workflow: { id: f.id, version: f.version, name: f.def.name }, inFactory: await this.service.factoryOf(f.factory), def: kind === 'session' ? f.def : defForArrival(f.def, kind), machine: this.host.machine(), lead: parent.lead, project, input }, this.host.now());
    await this.begin(run, { type: 'started', ...given });
    const started = (await this.service.runs.get(run.id)) ?? run;
    await this.host.chained?.(parent, stageId, started).catch((error: unknown) => console.error('[kestrel] could not record a run a workflow stage started', run.id, messageOf(error)));
    return started;
  }

  /**
   * Requests to other factories (factories/requests.ts), set where the runtime is built: a request stage's sending, what
   * a stage's session waits on when its turn ends, and the tool's sending.
   */
  requests: Pick<FactoryRequests, 'send' | 'awaitingOf' | 'sendFromSession'> | null = null;

  /**
   * `factory_request` from a session. A stage of a run here under way asks from that run, as asked mid-work by that
   * session (its run waits, and it is counted against the run). Any other session asks for itself (shared/factory-
   * requests.ts, "a request from an ordinary session"): its own bound, and the outcome comes back to it. A stage of a run
   * that is not running now is refused. Refused with the reason.
   */
  async requestFrom(sessionId: string, ask: { factory: string; words: string; title?: string | null; project?: string | null; waits: boolean }): Promise<{ arrival: string; factoryName: string; machine: { id: string; name: string }; run: Run | null; uncertain?: string; waits?: boolean }> {
    if (!this.factoriesOn()) throw new Refused(FACTORIES_OFF);
    if (!this.requests) throw new Refused('Requests to other factories are not wired on this computer.');
    const found = await this.stageOf(sessionId);
    if (found && found.run.state !== 'running') throw new Refused(stageNotRunningRefusal);
    // A stage's session of a run still under way that is not at its stage now (the run waits on it, or moved on) asks
    // from nowhere: never for itself, which would slip past the run's own bound.
    if (!found && (await this.service.runs.list()).some((r) => runIsMine(r, this.host.machine()) && (r.state === 'running' || r.state === 'waiting' || r.state === 'paused') && Object.values(r.stages).some((st) => st.session === sessionId))) throw new Refused(stageNotRunningRefusal);
    if (!found) return { ...(await this.requests.sendFromSession({ session: sessionId, ...ask })), run: null };
    const sent = await this.requests.send({ run: found.run, stage: null, session: sessionId, ...ask });
    return { ...sent, run: found.run };
  }

  /**
   * Whether Factories is switched on (shared/factories-switch.ts): no run of the account's workflows starts while it is
   * off; runs under way go on (switching it off waits for them). Set where the agents' book is (runtime.ts).
   */
  factoriesOn: () => boolean = () => true;

  /** Names this computer may be called by in a workflow's `on`, besides its id; set where the account is known. */
  computerNames: () => readonly string[] = () => [];

  // ---- what happens ----------------------------------------------------------------------------------------------

  /**
   * A user's control (retry, skip, pause, resume, stop) or a gate's answer. Resolves with the run as it now is;
   * refused with the step's words when it cannot be done now, or when the run is another computer's.
   */
  async control(id: string, event: RunEvent): Promise<Run> {
    const run = await this.service.runs.get(id);
    const module = run ? this.moduleFor(run) : null;
    if (run && event.type === 'stop' && module?.stopRun) {
      if (!runIsMine(run, this.host.machine())) throw new Refused(notHeldHere('run'));
      if (run.state === 'ended' || run.state === 'stopped') throw new Refused('The run is not running.');
      await module.stopRun(run, event.reason);
      return (await this.service.runs.get(id)) ?? run;
    }
    const held = module?.controlRefusal?.(run!) ?? null;
    if (held) throw new Refused(held);
    if (run && event.type === 'retry') await this.checkRetryWorkspace(run);
    return new Promise((resolve, reject) => {
      this.queue.push({
        run: id,
        event,
        person: true,
        answer: (result) => {
          if (result instanceof Error) reject(result);
          else if (result.act.type === 'tell') reject(new Refused(result.act.words));
          else resolve(result.run);
        },
      });
      void this.go();
    });
  }

  /**
   * `stage_report`: checked against the stage's choices and held until the stage's turn ends. Refused for a session
   * that is no stage of a running run here, naming the choices when `to` is not one of them, and for values that do not
   * fit the stage's outputs, naming the one.
   */
  async report(sessionId: string, raw: { outcome?: unknown; to?: unknown; headline?: unknown; summary?: unknown; evidence?: unknown; values?: unknown; card?: unknown }): Promise<string> {
    const found = await this.stageOf(sessionId);
    if (!found) throw new Refused('stage_report is only for a session that is a stage of a run under way, which this session is not. Say what you did in your reply instead.');
    const { run, id, stage } = found;
    if (!(REPORT_OUTCOMES as readonly unknown[]).includes(raw.outcome)) throw new Refused('Say the outcome: "done", "failed" or "blocked".');
    // Only the ways whose condition holds for the run's answers are offered (shared/workflow-conditions.ts).
    const open = openWays(run, id).filter((t) => t.on !== 'fail');
    const given = typeof raw.to === 'string' ? raw.to.trim() : '';
    const done = raw.outcome === 'done';
    // What it hands over, checked now, in the turn that can still put it right; only a done report hands anything over.
    const offered = typeof raw.values === 'object' && raw.values !== null && !Array.isArray(raw.values) ? Object.keys(raw.values).length > 0 : raw.values !== undefined && raw.values !== null;
    if (done && !stage.outputs && offered) throw new Refused('This stage hands over no values: leave "values" out, and put what you found in the summary.');
    const read = done && stage.outputs ? checkOutputs(stage.outputs, raw.values) : null;
    if (read && !read.ok) throw new Refused(`${read.problem} Report again with "values" that fit.`);
    const values = read?.ok ? read.answers : undefined;
    const routed = routedByOutputs(id, stage);
    if (done && routed && given) throw new Refused(KESTREL_ROUTES);
    const to = routed ? (run.route?.includes(id) ? passWayOf(run, id) : passAmong(id, stage, openWays(run, id, values)))?.stage ?? '' : given;
    if (done && routed && !to) throw new Refused('No way out of this stage is open for those values. Check them, or report "failed".');
    if (done && !routed && !open.some((t) => t.stage === to)) {
      const closed = stage.to.some((t) => t.stage === to);
      throw new Refused(`"${to || '(none)'}" is not ${closed ? 'open to this stage for this run\'s answers' : 'one of this stage\'s choices'}. Choose one of: ${open.map((t) => `"${t.stage}"${t.when ? ` (${t.when})` : ''}`).join(', ')}.`);
    }
    const summary = typeof raw.summary === 'string' ? raw.summary.trim().slice(0, SUMMARY_MAX) : '';
    if (!summary) throw new Refused('Give a short summary of what the stage did.');
    const line = checkHeadline(raw.headline);
    if ('refusal' in line) throw new Refused(line.refusal);
    const evidence = Array.isArray(raw.evidence) ? raw.evidence.filter((e): e is string => typeof e === 'string' && e.length > 0 && e.length < 1000).slice(0, EVIDENCE_MAX) : [];
    const card = done ? reportCardOf(run, id, raw.card) : undefined;
    this.reports.set(sessionId, { run: run.id, stage: id, attempt: attemptOf(run, id), report: { outcome: raw.outcome as StageReport['outcome'], to: done ? to : null, headline: line.headline, summary, evidence, ...(values ? { values } : {}), ...(card ? { card } : {}) } });
    const notes = card ? composedReportNotes(run.def, id, card) : [];
    if (!done && offered) notes.push('Its values were not kept: only a done report hands them over.');
    return [`Recorded: ${raw.outcome}${done ? `, on to "${to}"${routed ? ', which your values picked' : ''}` : ''}.`, ...notes, 'End your turn now; the run moves on when it ends.'].join(' ');
  }

  /**
   * A session's turn ended (delegation's `onChildState`): true when it is a stage of a run here, whose runner takes
   * it from there (its lead is not told of each stage); false for any other session. `failed`: the failure, when the
   * turn failed.
   */
  turnEnded(sessionId: string, failed: string | null): boolean {
    if (!this.stageSessions.has(sessionId)) return false;
    this.queue.push({ turn: sessionId, failed });
    void this.go();
    return true;
  }

  /** Whether a stage's session handed over a `stage_report` in the turn under way (held until it ends). */
  holdsReport(sessionId: string): boolean {
    return this.reports.has(sessionId);
  }

  /** Whether a session is a stage of a run here (its turns and cards are the runner's). */
  isStage(sessionId: string): boolean {
    return this.stageSessions.has(sessionId);
  }

  /**
   * A stage's session started a turn (the user answered it, or Kestrel sent one): a run waiting on the user at that
   * stage runs again. Nothing for any other session.
   */
  turnStarted(sessionId: string): void {
    if (!this.stageSessions.has(sessionId)) return;
    void this.forAsk(sessionId, (run) => ({ type: 'replied', stage: run.ask!.stage }));
    void this.forRequest(sessionId);
  }

  /** A stage's session that waited on another factory took its next turn (the outcome): its run goes on at that stage. */
  private async forRequest(sessionId: string): Promise<void> {
    const me = this.host.machine();
    for (const run of await this.service.runs.list()) {
      if (runIsMine(run, me) && run.state === 'waiting' && run.at && run.wait?.session === sessionId) await this.send(run.id, { type: 'replied', stage: run.at });
    }
  }

  /** A card of a stage's own waits on the user while its turn is under way (a permission or a question card). */
  askingNow(sessionId: string, line: string): void {
    if (!this.stageSessions.has(sessionId)) return;
    void this.stageOf(sessionId).then((found) => (found ? this.send(found.run.id, { type: 'asking', stage: found.id, line, kind: 'question' }) : undefined)).catch((error: unknown) => console.error('[kestrel] could not note a stage waiting on the user', error));
  }

  /** The user put a stage's card away unanswered, or it cannot be answered any more: its run is paused there. */
  declined(sessionId: string, reason: string): Promise<void> {
    return this.forAsk(sessionId, (run) => ({ type: 'declined', stage: run.ask!.stage, reason }));
  }

  /**
   * The user approved a design stage's card with comments: they are kept on the stage's record for the stages after it
   * (`designCommentsText`), never sent to the designer. Called before the designer is told to report.
   */
  approvedWith(sessionId: string, comments: string): Promise<void> {
    return this.forAsk(sessionId, (run) => ({ type: 'approved', stage: run.ask!.stage, comments }));
  }

  /** The user accepted a verify stage's claims on its card: the stage passes, by its pass way. */
  async accepted(sessionId: string, summary: string): Promise<void> {
    const found = await this.askingAt(sessionId);
    if (!found) return;
    const to = passThrough(openWays(found.run, found.id))?.stage ?? passThrough(found.stage.to)?.stage ?? null;
    if (!to) return;
    await this.send(found.run.id, { type: 'report', stage: found.id, report: { outcome: 'done', to, summary: summary.slice(0, SUMMARY_MAX), evidence: [] }, as: 'accepted' });
  }

  /** The run here waiting on the user (or paused while it did) at a stage this session works in, and that stage. */
  private async askingAt(sessionId: string): Promise<{ run: Run; id: string; stage: WorkflowStage } | null> {
    const me = this.host.machine();
    for (const run of await this.service.runs.list()) {
      if (!runIsMine(run, me) || !run.ask || !run.at || (run.state !== 'waiting' && run.state !== 'paused')) continue;
      if (sessionOfStage(run, run.ask.stage) === sessionId) return { run, id: run.ask.stage, stage: run.def.stages[run.ask.stage]! };
    }
    return null;
  }

  private async forAsk(sessionId: string, event: (run: Run) => RunEvent): Promise<void> {
    const found = await this.askingAt(sessionId);
    if (found) await this.send(found.run.id, event(found.run));
  }

  private async failedRunDays(): Promise<number> {
    return (await this.host.failedRunDays?.()) ?? FAILED_RUN_DAYS_DEFAULT;
  }

  /** The account's keep time for failed runs changed: what it no longer keeps is released, and the timer armed again. */
  keepTimeChanged(): void {
    void this.runner.run();
  }

  /** Releases every scheduled workspace whose runs are all done with it; the leads something stopped for now (`kept`). */
  private finishWorkspaces(runs: Run[]): Promise<Set<string>> {
    // One look at a time: two runs that end together would each release the same workspace.
    const next = this.finishing.then(() => this.finishWorkspacesNow(runs));
    this.finishing = next.catch(() => undefined);
    return next;
  }

  private async finishWorkspacesNow(runs: Run[]): Promise<Set<string>> {
    const kept = new Set<string>();
    if (!this.host.finishScheduledWorkspace) return kept;
    const groups = new Map<string, Run[]>();
    for (const run of runs) {
      if (!run.lead) continue;
      const group = groups.get(run.lead);
      if (group) group.push(run);
      else groups.set(run.lead, [run]);
    }
    const me = this.host.machine();
    const now = this.host.now();
    const days = await this.failedRunDays();
    for (const [lead, sharing] of groups) {
      // Stopped runs can still be retried, and so can a run that ended as failed through a stage's failure way (Retry stage
      // reopens it there, in this workspace, with its branch and its stages' sessions): a stopped one keeps it, a failed one
      // for its keep time (`failedRunKeptUntil`). A child may also keep working after its parent ends.
      if (sharing.some(r => r.state !== 'ended' || keepsForRetry(r, now, days) || r.input.kind !== 'schedule' || !runIsMine(r, me))) continue;
      try {
        if ((await this.host.finishScheduledWorkspace(lead, sharing)) === 'kept') kept.add(lead);
      } catch (error) {
        kept.add(lead);
        console.error('[kestrel] could not release a scheduled workspace', lead, messageOf(error));
      }
    }
    return kept;
  }

  /**
   * Retry stage on a scheduled run that ended as failed takes up the workspace it kept: refused once its keep time is up
   * or the workspace is gone, before anything in the run changes, whatever kind its stage is.
   */
  private async checkRetryWorkspace(run: Run): Promise<void> {
    if (run.state !== 'ended' || failedEndStage(run) === null || run.input.kind !== 'schedule' || !run.lead) return;
    if (keepsForRetry(run, this.host.now(), await this.failedRunDays()) && (await this.host.folderOf(run.lead))) return;
    throw new Refused(RETRY_WORKSPACE_GONE);
  }

  /** The sessions that are stages of this computer's runs under way, known before anything may wake one (Delegation.releaseWakes). */
  async learnStages(): Promise<void> {
    const me = this.host.machine();
    for (const run of await this.service.runs.list()) {
      if (!runIsMine(run, me) || (run.state !== 'running' && run.state !== 'waiting' && run.state !== 'paused')) continue;
      for (const rec of Object.values(run.stages)) if (rec.session) this.stageSessions.add(rec.session);
    }
  }

  /** After a restart: this computer's running runs picked up where they were. */
  async boot(): Promise<void> {
    await this.prepareCommandScratch();
    const me = this.host.machine();
    const runs = await this.service.runs.list();
    // Recover workspaces left between persisting the end and deleting the lead, including older versions.
    await this.finishWorkspaces(runs);
    for (const run of runs) {
      if (!runIsMine(run, me) || (run.state !== 'running' && run.state !== 'waiting' && run.state !== 'paused')) continue;
      for (const rec of Object.values(run.stages)) if (rec.session) this.stageSessions.add(rec.session);
      // Its work is over: the step it was at is carried out again, unless it was recorded as done.
      if (run.closing) {
        if (run.state === 'running') this.queue.push({ run: run.id, event: { type: 'steps-again' } });
        continue;
      }
      await this.deliverRunNotes(run);
      await this.raiseMissingCard(run);
      if (run.state !== 'running' || !run.at) continue;
      const stage = run.def.stages[run.at]!;
      const session = sessionOfStage(run, run.at);
      // A turn that ended while Kestrel was away: read as any turn's end (it may have ended asking the user).
      if (isSessionStage(stage) && session && !this.host.working(session)) this.queue.push({ turn: session, failed: null });
      else if (isSessionStage(stage) && !session) this.queue.push({ run: run.id, event: { type: 'retry' } });
      else if (stageKind(stage.does) === 'command') this.queue.push({ run: run.id, event: { type: 'retry' } });
    }
    await this.go();
  }

  /**
   * A run that waits on the person for its options or at a gate, whose card is not there: Kestrel stopped between
   * storing the wait and raising the card, so it is raised now. One whose card is open is left as it is.
   */
  private async raiseMissingCard(run: Run): Promise<void> {
    if (!this.host.hasAskCard || run.state !== 'waiting' || run.wait || run.ask) return;
    const gate = !run.startWait && run.at && stageKind(run.def.stages[run.at]!.does) === 'gate' ? run.at : null;
    if (!run.startWait && !gate) return;
    try {
      if (await this.host.hasAskCard(run)) return;
      if (gate) await this.host.raiseGate(run, gate);
      else await this.host.raiseOptions(run);
    } catch (error) {
      console.error('[kestrel] could not raise a waiting run\'s card again', run.id, messageOf(error));
    }
  }

  /** The steps Kestrel is carrying out now, by run: a pass, an action or a command, or an event that waits for the runs to be readable again. A run that waits (for the user, a session, a host) is none. */
  async goingOn(): Promise<{ id: string; title: string }[]> {
    const commands = new Set(this.commandInputs.keys());
    const pass = this.runner.working() || this.actions.working() || this.queue.length > 0;
    if (!pass && commands.size === 0) return [];
    const runs = (await this.service.runs.list()).filter((run) => commands.has(run.id));
    return [...runs.map((run) => ({ id: run.id, title: run.def.name })), ...(pass && runs.length === 0 ? [{ id: 'workflows', title: 'A workflow’s next step' }] : [])];
  }

  /** Told when a pass, an action or a command has ended. */
  onStep: () => void = () => undefined;

  private stepped(runner: Runner): void {
    void runner.idle().then(() => this.onStep());
  }

  async close(): Promise<void> {
    await Promise.all([this.runner.close(), this.actions.close()]);
    this.lanes.close();
  }

  // ---- the pass --------------------------------------------------------------------------------------------------

  /**
   * A new run and its start, as one write: it is first stored already at its first stage (or waiting for its options),
   * never as a run that has not started, so a restart finds either no run (its arrival starts it again) or one the
   * boot's rules pick up.
   */
  private async begin(run: Run, event: RunEvent): Promise<void> {
    // The scripts it runs are the versions in use now: a script changed mid-run changes the next run (section 8).
    if (this.host.pinArtifacts && Object.values(run.def.stages).some((s) => s.artifacts?.length)) {
      const pins = await this.host.pinArtifacts(run);
      if (Object.keys(pins).length) run = { ...run, artifacts: pins };
    }
    const titling = this.titleRunner(run);
    // Before the run's first step, which may make its lead (`stepHeld`).
    if (titling) this.untitledLeads.set(run.id, null);
    const started = new Promise<void>((resolve, reject) => {
      this.queue.push({ run: run.id, event, fresh: run, dropped: reject });
      void this.through(run.id).then(resolve);
    });
    if (titling) this.titleLater(run, titling, started);
    return started;
  }

  /**
   * Gives a new run a generated title in the background, as a session gets one: asked for while the run starts, and
   * written once it is stored, unless it has a title by then. A failure leaves it named by its text's first line.
   */
  private titleRunner(run: Run): ((text: string) => Promise<string | null>) | null {
    const titleRun = this.host.titleRun;
    return titleRun && wantsTitle(run) ? (text) => titleRun.call(this.host, text) : null;
  }

  private titleLater(run: Run, titleRun: (text: string) => Promise<string | null>, started: Promise<void>): void {
    const work = (async () => {
      const [raw] = await Promise.all([titleRun(run.input.text), started.catch(() => undefined)]);
      const title = runTitleOf(raw);
      if (!title) return;
      const titled = await this.service.runs.change(run.id, (stored) => {
        const write = titledRun(stored, title, this.host.machine(), this.host.now(), runIsMine);
        return { write, answer: write };
      });
      // Only a workspace lead made for this run, still named as it was made, takes the run's name: a lead it was started
      // from, inherited or reused is someone else's session and keeps its own.
      const made = this.untitledLeads.get(run.id);
      if (titled && made && titled.lead === made.lead) await this.host.retitleSession?.(made.lead, made.title, leadTitleOf(titled));
    })()
      .catch((error) => console.error('[kestrel] could not title a workflow run', messageOf(error)))
      .finally(() => this.untitledLeads.delete(run.id));
    this.titling.add(work);
    void work.finally(() => this.titling.delete(work));
  }

  private send(id: string, event: RunEvent): Promise<void> {
    this.queue.push({ run: id, event });
    return this.through(id);
  }

  /** Has the queue looked at now: by the pass under way, or by one that starts. */
  private go(): Promise<void> {
    this.lanes.look();
    return this.runner.run();
  }

  /** What was queued for a run is over, and what that led to: never waits for another run's step. */
  private through(id: string): Promise<void> {
    const pass = this.go();
    // A runner that closed takes nothing more.
    return this.runner.closed ? pass : this.lanes.through(id);
  }

  /** What an event takes hold of while it is stepped: its run, and the lead whose worktree the run works in. */
  private keysOf(item: Item, runs: readonly Run[]): string[] {
    const of = (run: Run): string[] => [run.id, ...(run.lead ? [`lead|${run.lead}`] : [])];
    if ('turn' in item) {
      const starting = this.starting.get(item.turn);
      const me = this.host.machine();
      const its = runs.filter((run) => run.id === starting?.run || (runIsMine(run, me) && run.state !== 'ended' && Object.values(run.stages).some((st) => st.session === item.turn)));
      return [`turn|${item.turn}`, ...(starting ? [starting.run] : []), ...its.flatMap(of)];
    }
    const run = runs.find((r) => r.id === item.run) ?? item.fresh;
    return run ? [item.run, ...of(run)] : [item.run];
  }

  private async drain(): Promise<void> {
    try {
      await this.queueTimeouts();
      await this.releaseExpiredWorkspaces();
      await this.lanes.drain(() => this.service.runs.list(), (item) => this.take(item));
      await this.armTimer();
    } catch (error) {
      // The runs could not be read. Who asked for something hears that it was not done; what Kestrel itself has to do (a
      // turn that ended, a command's exit) stays queued, and is taken when they can be read again.
      this.lanes.failed(error);
      this.runner.later(READ_AGAIN_MS, undefined, { retry: true });
      this.nudgeActionsIn(READ_AGAIN_MS);
      throw error;
    }
  }

  /** Whether an event that cannot be taken now goes, its asker told; false for one that stays queued. */
  private drop(item: Item): boolean {
    if ('turn' in item) return false;
    const tell = item.dropped ?? item.answer;
    if (!tell) return false;
    tell(new Refused(RUNS_UNREAD));
    return true;
  }

  /** One queued event. A failure is its asker's when someone waits for the answer, else it is said and the rest go on. */
  private async take(item: Item): Promise<void> {
    let answer = 'answer' in item ? item.answer : undefined;
    const answerOnce = (result: { run: Run; act: RunAct } | Error): void => {
      answer?.(result);
      answer = undefined;
    };
    try {
      if ('turn' in item) return await this.onTurn(item.turn, item.failed);
      if (item.commandSignal?.aborted) return;
      const { event } = item;
      const step = () => this.step(item.run, event, item.fresh, item.person ? answerOnce : undefined);
      const result = await (item.person ? forPerson(step) : step());
      if (event.type === 'session') this.starting.delete(event.session);
      answerOnce(result);
    } catch (error) {
      if (answer) answerOnce(error instanceof Error ? error : new Error(String(error)));
      else console.error(`[kestrel] a factory workflow could not move on: ${messageOf(error)}`);
    }
  }

  /** One event for one run: stepped and stored in one transaction, and its act carried out. */
  private async step(id: string, event: RunEvent, fresh?: Run, stored?: (result: { run: Run; act: RunAct }) => void): Promise<{ run: Run; act: RunAct }> {
    const current = (await this.service.runs.get(id)) ?? fresh;
    const releases: Array<() => void> = [];
    if (current?.lead && runIsMine(current, this.host.machine()) && this.host.holdWorktree) releases.push(await this.host.holdWorktree(current.lead));
    try {
      return await this.stepHeld(id, event, releases, fresh, stored);
    } finally {
      for (const release of releases) release();
    }
  }

  /** `told`: given what the step came to once it is stored, before what it sets going. */
  /** `releases` gathers the holds taken during the step (a prepared lead's), let go when the step is over. */
  private async stepHeld(id: string, event: RunEvent, releases: Array<() => void>, fresh?: Run, told?: (result: { run: Run; act: RunAct }) => void): Promise<{ run: Run; act: RunAct }> {
    const me = this.host.machine();
    const now = this.host.now();
    let prepared: string | undefined;
    /** The title a lead made in this step was given (`prepareLead`'s `created`). */
    let preparedTitle: string | undefined;
    let previousLead: string | null | undefined;
    let preparationError: string | undefined;
    // Publish the stage and its prepared lead together so the action pass cannot see an unprepared checkout.
    if (this.host.prepareLead) {
      const before = (await this.service.runs.get(id)) ?? fresh;
      if (before && runIsMine(before, me) && before.workflow.id !== PR_WORKFLOW_ID) {
        const { act } = workflowStep(before, event, now);
        // A first session stage of a run with no lead already brings its lead up through the session runtime. A run led by
        // a session that cannot hold its work (a foreman, which only reads) gets its own lead before its first session
        // stage too, so that stage is a guest there and what it commits is on the branch every later stage works on.
        if (act.type === 'run-command' || act.type === 'run-action' || act.type === 'raise-gate' || (act.type === 'start-session' && (!startsLikeInput(before) || !!before.lead))) {
          try {
            const lead = await this.host.prepareLead(before);
            if (lead.release) releases.push(lead.release);
            if (lead.created && this.untitledLeads.has(id)) this.untitledLeads.set(id, { lead: lead.lead, title: lead.created.title });
            preparedTitle = lead.created?.title;
            prepared = lead.lead;
            previousLead = before.lead;
          } catch (error) {
            preparationError = messageOf(error);
          }
        }
      }
    }
    const reading = await this.tryReading(id, fresh);
    const stepped = await this.service.runs.change<Refused | { run: Run; act: RunAct }>(id, (stored) => {
      const run = stored ?? fresh;
      if (!run) return { write: null, answer: new Refused(NO_SUCH) };
      if (!runIsMine(run, me)) return { write: null, answer: new Refused(notHeldHere('run')) };
      let result = workflowStep(run, event, now);
      // What the try this step ended ran on and spent, kept on its line (shared/stage-ran.ts).
      if (result.run !== run) result = { ...result, run: withTrySpend(run, result.run, (stage) => (reading?.stage === stage ? reading.spend : null)) };
      if (result.run !== run && prepared) result = { ...result, run: { ...result.run, lead: prepared } };
      if (result.run !== run && preparationError) {
        result = workflowStep(result.run, { type: 'stop', reason: preparationError, internal: true }, now);
      }
      // A new run whose start changed nothing (its options were refused) is still stored, as it was made.
      if (result.run === run) return { write: stored ? null : run, answer: result };
      const module = this.moduleFor(result.run);
      const written = module?.written ? module.written(run, result.run) : result.run;
      return { write: written, answer: { run: written, act: result.act } };
    });
    if (stepped instanceof Error) throw stepped;
    const result = stepped;
    told?.(result);
    // A lead made from the run as it was before this step, while the run got its generated title meanwhile (an answer to
    // its options, say, prepared after `titleLater` had finished): named after the run now that it is published.
    if (prepared && preparedTitle !== undefined && result.run.lead === prepared && result.run.input.title) {
      const title = leadTitleOf(result.run);
      if (title !== preparedTitle) await this.host.retitleSession?.(prepared, preparedTitle, title).catch((error) => console.error('[kestrel] could not rename a workflow run\'s lead', messageOf(error)));
    }
    // A gate answered from anywhere but its card (a route, a phone's control): its card says so too.
    if ((event.type === 'answer' || event.type === 'options') && result.act.type !== 'tell') {
      const cardLead = previousLead === undefined ? result.run.lead : previousLead;
      await this.host.closeGates({ ...result.run, lead: cardLead }, 'Answered elsewhere').catch(() => undefined);
    }
    if (event.type === 'skip' && result.act.type !== 'tell') await this.removeCommandInput(id);
    // A ticket card of a try the run has left (skipped, tried again, or raised by a try superseded while it was raising it) is taken down: it must not change the tracker later.
    if (result.act.type !== 'tell' && (hasStepCards(result.run) || (event.type === 'action' && isSuperseded(result.run, event)))) await this.host.closeStaleStepCards?.(result.run).catch(() => undefined);
    if (result.act.type !== 'tell') await this.deliverRunNotes(result.run);
    await this.carry(result.run, result.act);
    // Resumed at an action: one paused while it was being looked up did nothing then, and is looked at again.
    if (event.type === 'resume' && result.act.type !== 'tell' && this.moduleFor(result.run)) this.nudgeActions();
    return result;
  }

  /**
   * The spend so far of the session of the try under way at the run's stage, read before a step that may end it, or null
   * when no try there records what it ran on (a gate, a command, an older run) or the session is not known here.
   */
  private async tryReading(id: string, fresh?: Run): Promise<{ stage: string; spend: StageSpend } | null> {
    if (!this.host.stageRan) return null;
    const run = (await this.service.runs.get(id)) ?? fresh;
    const stage = run?.at;
    if (!run || !stage || !run.stages[stage]?.ran || !runIsMine(run, this.host.machine())) return null;
    const session = sessionOfStage(run, stage);
    const known = session ? await this.host.stageRan(session).catch(() => null) : null;
    return known ? { stage, spend: spendOf(known.usage) } : null;
  }

  /** The event that records what a try of a session stage begins on, or null when that is not known here. */
  private async ranEvent(run: Run, stage: string, session: string): Promise<RunEvent | null> {
    const known = await this.host.stageRan?.(session).catch(() => null);
    return known ? { type: 'ran', stage, ran: known.ran, usage: known.usage } : null;
  }

  private async deliverRunNotes(run: Run): Promise<void> {
    if (!this.host.deliverRunNote || !run.at || run.closing || (run.state !== 'running' && run.state !== 'waiting') ||
        !isSessionStage(run.def.stages[run.at]!)) return;
    const session = sessionOfStage(run, run.at);
    if (!session) return;
    for (const note of run.notes ?? []) {
      if (note.session) continue;
      try {
        await this.host.deliverRunNote(session, note);
      } catch (error) {
        console.error('[kestrel] could not deliver a run note', messageOf(error));
        return;
      }
      await this.service.runs.change(run.id, (latest) => ({
        write: latest ? { ...latest, notes: latest.notes?.map((n) => n.id === note.id ? { ...n, session } : n), updatedAt: Math.max(latest.updatedAt, this.host.now()) } : null,
        answer: undefined,
      }));
    }
  }

  private async carry(run: Run, act: RunAct): Promise<void> {
    switch (act.type) {
      case 'start-session':
        return this.startSession(run, act.stage, act.text);
      case 'send-turn': {
        this.stageSessions.add(act.session);
        // What this try begins on, and the session's spend so far as its baseline: recorded before its turn can end.
        const ran = await this.ranEvent(run, act.stage, act.session);
        if (ran) this.queue.unshift({ run: run.id, event: ran });
        await this.host.sendTurn(act.session, act.text).catch((error: unknown) => this.queueStop(run, `The stage "${run.def.stages[act.stage]!.name}" could not be given its turn: ${messageOf(error)}`));
        return;
      }
      case 'run-command':
        return this.runCommand(run, act.stage, act.command, act.timeoutMinutes);
      case 'run-action':
        if (!this.moduleFor(run)) {
          const stage = run.def.stages[act.stage]!;
          this.queueStop(run, unsupportedAction(stage.name, act.action));
        } else this.nudgeActions();
        return;
      // A card is raised behind the step, never inside it: the step may be a press of another card in the same
      // conversation (a foreman's start let go, a gate after a gate), which raising would wait on.
      case 'raise-options':
        return this.behind(this.host.raiseOptions(run).catch((error: unknown) => console.error('[kestrel] could not ask for a run\'s options', run.id, messageOf(error))));
      case 'raise-gate':
        return this.behind(this.host.raiseGate(run, act.stage).catch((error: unknown) => void this.send(run.id, { type: 'stop', internal: true, reason: `The gate "${run.def.stages[act.stage]!.name}" could not be shown: ${messageOf(error)}` })));
      case 'stop': {
        await this.halt(run, `The run "${run.def.name}" stopped: ${act.reason}`, `Stopped: ${act.reason}`);
        this.nudgeActions();
        if (run.quiet) return;
        const last = run.history.at(-1);
        const diagnostic = last?.stage === run.at && last?.outcome === 'exited' ? lastSummary(run) : '';
        await this.host.tellLead(run, `[Kestrel] The run "${run.def.name}" (${run.id}) stopped at "${run.at ? run.def.stages[run.at]!.name : 'its start'}": ${act.reason}${diagnostic}${failedStepsText(run)} The user can retry or skip that stage, or leave it stopped.${runLinkLine(run)}`).catch((error: unknown) => console.error('[kestrel] could not deliver workflow result', run.id, messageOf(error)));
        return;
      }
      case 'end':
        await this.removeCommandInput(run.id);
        // A run that waits on this one (a workflow stage) looks again.
        this.nudgeActions();
        await this.host.closeGates(run, act.reason).catch(() => undefined);
        if (run.def.archiveOnSuccess && !failedFinish(run)) {
          await this.host.archiveRunSessions?.(run).catch(error => console.error('[kestrel] could not archive workflow stages', run.id, messageOf(error)));
        }
        // Every scheduled workspace, not only this run's: one a failed run kept for Retry stage is released once its time is up.
        if (run.input.kind === 'schedule' && endedFailed(run)) await this.host.saveFindings?.(run).catch(error => console.error('[kestrel] could not save scheduled findings', run.id, messageOf(error)));
        if (run.input.kind === 'schedule' && run.lead) {
          const kept = await this.finishWorkspaces(await this.service.runs.list());
          // Held back for now (its last stage's turn still ending, this step's own hold): tried again, as an expired one is.
          // However this run ended: a failed run sharing the lead may be the one waiting. Nothing owed is dropped by the next look.
          if (kept.has(run.lead)) this.expiredRetryAt.set(run.lead, this.host.now() + EXPIRED_RELEASE_RETRY_MS);
        }
        if (run.quiet || (quietFinish(run) && run.input.kind !== 'session')) return;
        await this.host.tellLead(run, `[Kestrel] The run "${run.def.name}" (${run.id}) ${endedFailed(run) ? 'failed' : 'finished'}. ${act.reason}${lastSummary(run)}${failedStepsText(run)}${runLinkLine(run)}`).catch((error: unknown) => console.error('[kestrel] could not deliver workflow result', run.id, messageOf(error)));
        return;
      case 'run-step':
        // Stopped or skipped in the middle of its work, that work is over before the first step.
        if (act.halt !== undefined) await this.halt(run, `The run "${run.def.name}" does not go on with this stage: ${act.halt}`, act.halt);
        this.nudgeActions();
        return;
      case 'tell':
      case 'none':
        return;
    }
  }

  /** Whatever the run's stage still has going ends: its command, its session's turn, its open cards. */
  private async halt(run: Run, toSession: string, toCard: string): Promise<void> {
    await this.removeCommandInput(run.id);
    const session = run.at ? sessionOfStage(run, run.at) : null;
    if (session && this.host.working(session)) await this.host.stopTurn(session, toSession).catch(() => undefined);
    await this.host.closeGates(run, toCard).catch(() => undefined);
  }

  /** Work carried on behind the step, waited out by `quiesce()` as a command is. */
  private behind(work: Promise<unknown>): void {
    const tracked: Promise<void> = work.then(() => undefined).finally(() => this.commands.delete(tracked));
    this.commands.add(tracked);
  }

  private queueStop(run: Run, reason: string): void {
    this.queue.unshift({ run: run.id, event: { type: 'stop', reason, internal: true } });
  }

  private async startSession(run: Run, stage: string, text: string): Promise<void> {
    const s = run.def.stages[stage]!;
    const fromInput = startsLikeInput(run);
    if (!run.lead && !(fromInput && run.project)) return this.queueStop(run, 'It has no session to start its stages from.');
    const started = (id: string) => {
      this.stageSessions.add(id);
      this.starting.set(id, { run: run.id, stage });
    };
    const startedAt = new Date(run.startedAt).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'medium' });
    const title = `${`${s.name}: ${runNameOf(run)}`.slice(0, 57 - startedAt.length)} · ${startedAt}`;
    try {
      const id = run.lead
        ? await this.host.startStage(run.lead, { does: s.does, brief: text, title, factory: run.inFactory?.id ?? null, ...(s.preset ? { preset: s.preset } : {}), ...(fromInput ? { auto: true, project: run.project } : {}) }, started)
        : await this.host.startLead(run.project!, { does: s.does, brief: text, title, readOnly: s.readOnly === true, factory: run.inFactory?.id ?? null, ...(s.preset ? { preset: s.preset } : {}) }, started);
      this.stageSessions.add(id);
      // Recorded before anything else of this run is taken: its turn may end at any moment.
      const recorded = { run: run.id, event: { type: 'session', stage, session: id } as RunEvent };
      this.queue.unshift(recorded);
      // Then what it runs on, straight after its session (or first, when that was taken meanwhile).
      const ran = await this.ranEvent(run, stage, id);
      if (ran) this.queue.splice(this.queue.indexOf(recorded) + 1, 0, { run: run.id, event: ran });
    } catch (error) {
      this.queueStop(run, `The stage "${s.name}" could not start: ${messageOf(error)}`);
    }
  }

  private async runCommand(run: Run, stage: string, command: string, minutes: number): Promise<void> {
    // A restart is about to happen: the command starts once it did not, or is run by the next start (`boot`). Not waited
    // for here: the run stands at its stage, and whoever started it has its answer.
    const may = this.host.mayStart?.() ?? true;
    if (may !== true) return this.behind(may.then((open) => (open ? this.commandAgain(run.id, stage) : undefined)));
    const cwd = run.lead ? await this.host.folderOf(run.lead) : null;
    if (!cwd) return void this.queue.unshift({ run: run.id, event: { type: 'exit', stage, synthetic: true, code: 127, output: 'The lead has no working folder. Restore its worktree or start the run from a session with a project folder.' } });
    await this.removeCommandInput(run.id);
    // Read before anything is written: a secret this computer cannot read stops the stage with the reason, and the
    // command never runs without it.
    let secrets: Record<string, string> = {};
    const named = run.def.stages[stage]?.secrets;
    if (named && Object.keys(named).length > 0) {
      try {
        if (!this.host.commandSecrets) throw new Refused('Kestrel Vault is unavailable on this computer, so the stage\'s secrets cannot be read.');
        secrets = await this.host.commandSecrets(run, named);
      } catch (error) {
        this.queue.unshift({ run: run.id, event: { type: 'exit', stage, synthetic: true, code: 126, output: messageOf(error) } });
        return;
      }
    }
    // Its variables, filled in from the run now: one that came out with a key shape stops the stage before the command runs.
    const env = filledEnv(run.def.stages[stage]?.env, textSourceOf(run));
    if (!env.ok) return void this.queue.unshift({ run: run.id, event: { type: 'exit', stage, synthetic: true, code: 126, output: env.problem } });
    let files: Awaited<ReturnType<typeof writeCommandFiles>>;
    try {
      await this.prepareCommandScratch();
      const context = await this.host.commandContext?.(run);
      const root = this.host.commandScratch ?? await mkdtemp(join(tmpdir(), 'kestrel-command-test-'));
      files = await writeCommandFiles(root, run, stage, context?.project ?? '', commandInputOf(run, context?.source)).catch(async (error: unknown) => {
        if (!this.host.commandScratch) await clearCommandScratch(root);
        throw error;
      });
      if (!this.host.commandScratch) files.remove = () => clearCommandScratch(root);
    } catch (error) {
      this.queue.unshift({ run: run.id, event: { type: 'exit', stage, synthetic: true, code: 126, output: messageOf(error) } });
      return;
    }
    // The artifacts it names, at the run's versions, into its private folder: one that cannot be supplied stops the
    // stage before the command runs, naming it and the computer (section 8). The command never runs without one.
    const artifacts = run.def.stages[stage]?.artifacts ?? [];
    if (artifacts.length) {
      try {
        if (!this.host.commandArtifacts) throw new Refused(artifactsUnavailable.noStore);
        const folder = join(files.folder, ARTIFACTS_FOLDER);
        await this.host.commandArtifacts(run, artifacts, folder);
        files.vars[COMMAND_INPUT_ENV.artifactsDir] = folder;
      } catch (error) {
        await files.remove().catch(() => undefined);
        this.queue.unshift({ run: run.id, event: { type: 'exit', stage, synthetic: true, code: 126, output: messageOf(error) } });
        return;
      }
    }
    const token = randomBytes(24).toString('base64url');
    this.commandTokens.set(token, { run: run.id, stage });
    files.vars[COMMAND_INPUT_ENV.commandToken] = token;
    const abort = new AbortController();
    this.commandInputs.set(run.id, { remove: files.remove, abort });
    const work = this.host
      .runCommand(cwd, command, minutes * MINUTE, { ...files.vars, ...env.vars, ...secrets }, abort.signal, secrets)
      .finally(() => this.commandTokens.delete(token))
      .catch((error: unknown) => ({ code: 126, synthetic: true, output: messageOf(error) }))
      .then(async ({ code, synthetic, output: printed }) => {
        // Nothing the command printed carries a secret's value into the run, its history or a notification: the host
        // blanks the output as printed; this pass covers what it added and a host that did not.
        const output = redactSecrets(printed, secrets);
        if (abort.signal.aborted) return;
        // The command's own report, blanked the same way as its output: read far enough past the kept length that a
        // value starting inside it is whole when blanked, then cut.
        const longest = Math.max(0, ...Object.values(secrets).map((v) => Buffer.byteLength(v)));
        const written = redactSecrets(await files.readReport(REPORT_READ_MAX + longest), secrets).slice(0, REPORT_READ_MAX).trim();
        // What it hands over, read only where it passed; one that does not fit fails the stage with the reason.
        const def = run.def.stages[stage]!;
        const finished = !synthetic && def.endSuccessfullyOn?.includes(code) === true;
        const handed = def.outputs && !synthetic && (code === 0 || finished) ? readOutputFile(def.outputs, await files.readOutput(OUTPUT_FILE_MAX), secrets, finished) : null;
        await files.remove().catch((error: unknown) => console.error('[kestrel] could not remove workflow command files', messageOf(error)));
        if (abort.signal.aborted) return;
        this.queue.push({ run: run.id, event: { type: 'exit', stage, code, synthetic, output: output.slice(-OUTPUT_KEPT), ...(written ? { report: written } : {}), ...(handed ? (handed.ok ? { values: handed.answers } : { misfit: handed.problem }) : {}) }, commandSignal: abort.signal });
        await this.through(run.id);
        if (this.commandInputs.get(run.id)?.abort === abort) this.commandInputs.delete(run.id);
        this.onStep();
      });
    this.behind(work);
  }

  /** A command a restart held back, now that the restart did not happen: as `boot` runs it, unless the run has gone on since. */
  private async commandAgain(id: string, stage: string): Promise<void> {
    const run = await this.service.runs.get(id);
    if (run?.state !== 'running' || run.at !== stage || run.closing || this.commandInputs.has(id)) return;
    this.queue.push({ run: id, event: { type: 'retry' } });
    await this.through(id);
  }

  private prepareCommandScratch(): Promise<void> {
    return this.scratchReady ??= this.host.commandScratch ? clearCommandScratch(this.host.commandScratch) : Promise.resolve();
  }

  private async removeCommandInput(id: string): Promise<void> {
    const input = this.commandInputs.get(id);
    if (!input) return;
    this.commandInputs.delete(id);
    input.abort.abort();
    await input.remove().catch((error: unknown) => console.error('[kestrel] could not remove workflow command files', messageOf(error)));
  }

  /** A stage's turn ended: its held report, a verify stage's claims, or a turn without a report. */
  private async onTurn(sessionId: string, failedWhy: string | null): Promise<void> {
    const found = await this.stageOf(sessionId);
    const held = this.reports.get(sessionId);
    if (!found) return void this.reports.delete(sessionId);
    const { run, id, stage } = found;
    // A design stage that drew something waits on its card, whatever it reported: "Looks right" has it report. The
    // report is read meanwhile (`holdsReport`), then let go.
    const design = failedWhy ? null : await this.host.showDesign(sessionId);
    this.reports.delete(sessionId);
    if (design) return void (await this.step(run.id, { type: 'asking', stage: id, line: design.line, kind: 'design', ...(design.drawings ? { drawings: design.drawings } : {}) }));
    const claims = this.host.takeClaims(sessionId);
    if (claims && (await this.host.isVerify(stage.does))) return this.onClaims(run, id, stage, sessionId, claims);
    // A report made in an earlier try (retried by hand while its turn went on) hands over that try's values, not this one's.
    if (held && held.run === run.id && held.stage === id && (!stage.outputs || held.attempt === attemptOf(run, id))) {
      const result = await this.step(run.id, { type: 'report', stage: id, report: held.report });
      if (held.report.card && this.host.raiseReportCard) this.behind(this.host.raiseReportCard(result.run, id).catch((error: unknown) => console.error('[kestrel] could not show a stage\'s card', run.id, messageOf(error))));
      return;
    }
    if (failedWhy) return void (await this.step(run.id, { type: 'report', stage: id, report: { outcome: 'failed', to: null, summary: `Its turn failed: ${failedWhy}`, evidence: [] } }));
    const asks = await this.host.askOf(sessionId);
    if (asks) return void (await this.step(run.id, { type: 'asking', stage: id, line: asks, kind: 'question' }));
    // It asked another factory and waits for the outcome, which comes back as a message starting its next turn.
    const awaiting = await this.requests?.awaitingOf(run, sessionId).catch(() => null);
    if (awaiting) return void (await this.step(run.id, { type: 'awaiting', stage: id, line: awaiting.line, on: awaiting.on }));
    await this.step(run.id, { type: 'turn-ended', stage: id });
  }

  /**
   * A verify stage's claims: shown on the verify card. None failed, or a failure the stage has a way for: the run
   * goes that way and the card says so. A failure it has no way for waits on the user's choice on the card.
   */
  private async onClaims(run: Run, id: string, stage: WorkflowStage, sessionId: string, claims: HandedClaims): Promise<void> {
    const report = claimsReport({ to: openWays(run, id) }, claims);
    const failures = claims.claims.filter((c) => c.result === 'fails').length;
    // Claims it could not try are not counted as tried (Results' Verification line).
    const counted = { tried: claims.claims.filter((c) => c.result === 'works' || c.result === 'fails').length, failed: failures };
    const way = report.outcome === 'done' ? report.to : (failWay(run, id)?.stage ?? null);
    const went = way ? wentLine(run, way) : null;
    const line = await this.host.showClaims(sessionId, claims, builderOf(run, id), went).catch((error: unknown) => (console.error('[kestrel] could not show a verify stage\'s claims', error), null));
    if (report.outcome === 'done' || way || line === null) return void (await this.step(run.id, { type: 'report', stage: id, report, ...(report.outcome === 'done' ? { as: 'passed' as const } : {}), failures, claims: counted }));
    await this.step(run.id, { type: 'asking', stage: id, line, kind: 'verify', failures, claims: counted });
  }

  /** The running run here whose stage under way works in this session, and that stage. */
  /** The factory of the run a session is a stage of (null in a run of none), or undefined when it is no stage here. */
  async factoryOfStage(sessionId: string): Promise<string | null | undefined> {
    const found = await this.stageOf(sessionId);
    return found ? (found.run.inFactory?.id ?? null) : undefined;
  }

  /** The run and stage of the command a `KESTREL_COMMAND_TOKEN` was made for, while it runs; null otherwise. */
  async commandOf(token: string): Promise<{ run: Run; stage: string } | null> {
    const found = typeof token === 'string' && token ? this.commandTokens.get(token) : undefined;
    const run = found ? await this.service.runs.get(found.run) : null;
    return run && found ? { run, stage: found.stage } : null;
  }

  async storeStageOf(sessionId: string): Promise<{ factory: string | null; writer: string; run: string; stage: string; lead: string | null } | null> {
    const found = await this.stageOf(sessionId);
    return found ? { factory: found.run.inFactory?.id ?? null, writer: `Run ${found.run.id} stage ${found.id}`, run: found.run.id, stage: found.id, lead: found.run.lead } : null;
  }

  private async stageOf(sessionId: string): Promise<{ run: Run; id: string; stage: WorkflowStage } | null> {
    const me = this.host.machine();
    for (const run of await this.service.runs.list()) {
      if (!runIsMine(run, me) || !run.at || run.closing || !(run.state === 'running' || (run.state === 'waiting' && run.ask))) continue;
      const stage = run.def.stages[run.at]!;
      if (isSessionStage(stage) && sessionOfStage(run, run.at) === sessionId) return { run, id: run.at, stage };
    }
    // Started, and not yet recorded on its run.
    const starting = this.starting.get(sessionId);
    const run = starting ? await this.service.runs.get(starting.run) : null;
    if (!starting || !run || run.state !== 'running' || run.closing || run.at !== starting.stage) return null;
    return { run, id: starting.stage, stage: run.def.stages[starting.stage]! };
  }

  // ---- time ------------------------------------------------------------------------------------------------------

  private async queueTimeouts(): Promise<void> {
    const now = this.host.now();
    const me = this.host.machine();
    let due = false;
    for (const run of await this.service.runs.list()) {
      const at = runIsMine(run, me) ? nextTimeout(run) : null;
      if (at !== null && at <= now && !this.queue.some((item) => 'event' in item && item.run === run.id && item.event.type === 'timeout')) this.queue.push({ run: run.id, event: { type: 'timeout' } });
      // A wait stage whose time came (shared/workflow-steps.ts): its module passes it.
      if (runIsMine(run, me) && run.state === 'waiting' && run.wait?.until !== undefined && run.wait.until <= now) due = true;
    }
    if (due) this.nudgeActions();
  }

  /**
   * Scheduled workspaces kept for Retry stage whose time is up, released. A lead released (or never this cleanup's) is
   * not looked at again by this process, as a pass runs often and released runs stay listed; one something stopped for
   * now (a guest still working) is tried again after EXPIRED_RELEASE_RETRY_MS, its timer armed for it.
   */
  private async releaseExpiredWorkspaces(): Promise<void> {
    const runs = await this.service.runs.list();
    const now = this.host.now();
    const me = this.host.machine();
    const days = await this.failedRunDays();
    // A child workflow shares its caller's lead, so a lead is over only once no run of it still needs the workspace: one
    // released for the first run's time would be left out when the last one's comes.
    const needed = new Set(runs.flatMap((r) => (r.lead && (r.state !== 'ended' || keepsForRetry(r, now, days)) ? [r.lead] : [])));
    const over = new Set(runs.flatMap((r) => (runIsMine(r, me) && r.lead && !needed.has(r.lead) && r.input.kind === 'schedule' && failedEndStage(r) !== null
      && r.endedAt !== undefined ? [r.lead] : [])));
    // A lead kept again (its time extended), reopened by Retry stage or gone is owed no release: a deadline left behind
    // would arm the timer for a moment already past, every second. Expired again later, it is looked at afresh.
    for (const lead of this.expiredRetryAt.keys()) if (!over.has(lead)) this.expiredRetryAt.delete(lead);
    for (const lead of this.expiredDone) if (!over.has(lead)) this.expiredDone.delete(lead);
    const expired = new Set([...over].filter((lead) => !this.expiredDone.has(lead) && (this.expiredRetryAt.get(lead) ?? 0) <= now));
    if (expired.size === 0) return;
    const kept = await this.finishWorkspaces(runs.filter((r) => r.lead !== null && expired.has(r.lead)));
    for (const lead of expired) {
      if (kept.has(lead)) this.expiredRetryAt.set(lead, now + EXPIRED_RELEASE_RETRY_MS);
      else {
        this.expiredRetryAt.delete(lead);
        this.expiredDone.add(lead);
      }
    }
  }

  private async armTimer(): Promise<void> {
    const me = this.host.machine();
    const runs = await this.service.runs.list();
    const now = this.host.now();
    const next = runs.flatMap((run) => (runIsMine(run, me) ? [nextTimeout(run) ?? [], run.state === 'waiting' && run.wait?.until !== undefined ? run.wait.until : []].flat() : []));
    // A workspace kept for Retry stage is released when its time is up, though no other scheduled run ends meanwhile.
    const days = await this.failedRunDays();
    for (const run of runs) {
      const until = runIsMine(run, me) && run.lead && run.input.kind === 'schedule' ? failedRunKeptUntil(run, days) : null;
      if (until !== null && until > now && Number.isFinite(until)) next.push(until);
    }
    next.push(...this.expiredRetryAt.values());
    // At most an hour ahead: a wait may be weeks away, past what a timer can hold, and every pass arms it again.
    if (next.length > 0) this.runner.later(Math.min(HOUR, Math.max(1_000, Math.min(...next) - this.host.now())), undefined, { retry: true });
  }
}

const NO_SUCH = 'There is no such run.';
/** The store could not be read: nothing was started or changed. */
const RUNS_UNREAD = 'Kestrel could not read its workflow runs, so nothing was done. Try again.';

/**
 * A done report's card data checked against its stage's template (docs/designs/factory-cards.md): refused naming the
 * slot when it does not check, when the stage has no card to report, or when a stage that runs under an approval reports
 * a plan other than the approved one. Nothing is cut short.
 */
function reportCardOf(run: Run, id: string, raw: unknown): StoredCard | undefined {
  const stage = run.def.stages[id]!;
  const source = cardSourceOf(run.def, id);
  const read = checkStageCard(run.def, id, raw ?? null);
  if (!source || !read) {
    if (raw !== undefined && raw !== null) throw new Refused(`"${stage.name}" reports no card: leave "card" out.`);
    return undefined;
  }
  const what = source.kind === 'template' ? `The card "${source.template?.title ?? source.id}"` : 'The card it composed';
  if (!read.ok) throw new Refused(`${what} does not check: ${read.problem}`);
  // A stage that runs under an approval reports the approved plan, whichever kind of card it reports.
  const approved = stage.requires ? run.approvals?.[stage.requires]?.plan : null;
  const reported = source.kind === 'template' ? (source.template?.plan ? (read.value as Record<string, unknown>)[source.template.plan] : undefined) : (read.value as { plan?: string }).plan;
  const hasPlan = source.kind === 'template' ? !!source.template?.plan : reported !== undefined;
  if (hasPlan && approved && reported !== approved) throw new Refused(`This stage runs under the approved plan ${approved}; the card reports ${String(reported)}. Report what was approved, or report "failed": a changed plan needs a fresh review.`);
  return read.value;
}

/** A start's answers to the options, checked before anything is stored (the required ones may be asked for later). */
function optionsGiven(fields: Parameters<typeof checkAnswers>[0], options: unknown): { options?: Answers } {
  if (options === undefined || options === null) return {};
  const read = checkAnswers(fields, options, 'The options', true);
  if (!read.ok) throw new Refused(read.problem);
  return { options: read.answers };
}
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** A verify stage passes with at least one working claim and no failures. */
export function claimsReport(stage: Pick<WorkflowStage, 'to'>, handed: HandedClaims): StageReport {
  const worked = handed.claims.filter((c) => c.result === 'works').length;
  const failed = handed.claims.filter((c) => c.result === 'fails' || worked === 0);
  const counts = `${worked} of ${handed.claims.length} claims worked`;
  if (worked > 0 && failed.length === 0) return { outcome: 'done', to: passThrough(stage.to)?.stage ?? null, summary: `${counts}. ${handed.summary}`.trim(), evidence: [] };
  return { outcome: 'failed', to: null, summary: `${counts}: ${failed.map((c) => `${c.claim}: ${c.result}${c.note ? ` (${c.note})` : ''}`).join('; ')}`.slice(0, SUMMARY_MAX), evidence: [] };
}

/** Where a verify stage's round took the run, as its card says. */
const wentLine = (run: Run, to: string): string => (to === 'end' ? 'The run went on to its end' : `The run went on to "${run.def.stages[to]?.name ?? to}"`);

/** The steps that failed on the way, for the lead: the run went on past them, or stopped for one. */
const failedStepsText = (run: Run): string => {
  const failed = failedSteps(run);
  if (failed.length === 0) return '';
  const said = failed.slice(0, 5).map((s) => `"${s.name}" after "${run.def.stages[s.stage]?.name ?? s.stage}": ${s.line}`).join(' ');
  return ` ${failed.length} ${failed.length === 1 ? 'step' : 'steps'} failed: ${said}${failed.length > 5 ? ` and ${failed.length - 5} more.` : ''}`;
};

const lastSummary = (run: Run): string => {
  const last = run.history.at(-1);
  const summary = last?.report || last?.summary;
  return last && summary ? ` The last stage, "${last.stage}", said: ${summary}` : '';
};
