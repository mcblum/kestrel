// A workflow's definition (Factories design, section 6): one document, checked here and nowhere else. `parseWorkflow`
// reads a definition (an object, or its JSON text) and either gives it back in its canonical shape or says what is wrong
// with it; `workflowProblem` is the same check with the problem alone; `workflowText` is the canonical serialization, the
// one text a version is compared and shown by. Every refusal names the place in the document it is about
// ("stages.review.to[1].stage: …"). Pure and browser-safe.
//
// A stage does one of five things: `role` or `agent` (a session, started as `delegate` starts one), `action` (one of
// WORKFLOW_ACTIONS, which Kestrel itself carries out), `command` (a shell command whose exit says pass or fail), or
// `gate` (a card the user answers with the stage's `to` as its choices). Loops are allowed; the workflow's `limits` and
// each stage's `retries` bound them (shared/workflow-run.ts).
import { deepFrozen, memoByText } from '../core/text-memo.ts';
import { computerIdOf, computerLabel, isComputerRef, type AccountComputers } from '../computers/account-computers.ts';
import { holdsKey } from '../projects/project-material-record.ts';
import { CHAIN_DEPTH_MAX } from './workflow-chain.ts';
import { NEST_ID, NEST_NAME } from '../factories/factory-ids.ts';
import { NEST_TAKES_NO_REQUESTS, OWN_FACTORY_REFUSAL, notAFactoryRefusal, projectNotThereRefusal, REQUESTS_PER_RUN } from '../factories/factory-requests.ts';
import { roleNamed, type RoleDef } from '../core/roles.ts';
import { readInput } from './workflow-input.ts';
import { checkAnswers, parseForm, STAGE_OUTCOME_FIELDS, type Answers, type Field } from './workflow-fields.ts';
import { conditionJson, parseCondition, refsOf, type Condition } from './workflow-conditions.ts';
import { strandedDetail, type CheckedStage } from './workflow-stranded.ts';
import { TEXT_FIELD_WORDS, withRoomForMessages } from './workflow-message-fields.ts';
import { allOutputRefs, outputRefs, OUTPUTS_WORDS, readOutputs, VERIFY_HANDS_OVER_NONE } from './workflow-outputs.ts';
import { COMMAND_ENV_WORDS, commandRefProblem, envRefsProblem, readEnv } from './workflow-env.ts';
import { FORMAT_WORDS, readStart, startOut } from './workflow-format.ts';
import { FAIL_WAYS_WORDS, routedByOutputs, waysProblem } from './workflow-ways.ts';

import { COMMAND_INPUT_WORDS } from './workflow-command-input.ts';
import { failedRunKeepProblem, type FailedRunKeepTime } from './failed-run-days.ts';
import { isStepAction, notifyChannelProblem, readStepParams, STEP_ACTION_WORDS, StepProblem, stepFields, stepSendsPrompt, stepTexts, textRefsProblem, type StepParams } from './workflow-steps.ts';
import { afterFields, afterNamesProblem, afterOrderProblem, afterTextProblem, afterTexts, AFTER_WORDS, laterKeyProblem, LATER_STAGE_KEYS, LATER_WORKFLOW_KEYS, readAfter, readsAfter, stepOut, thisRefProblem, thisScope, type AfterStep } from './workflow-after.ts';
import { COMMAND_SECRETS_MAX, COMMAND_SECRETS_WORDS, envNameProblem, vaultKeyProblem } from './command-secrets.ts';
import { COMMAND_ARTIFACTS_WORDS, commandArtifactsOf } from './command-artifacts.ts';
import { CARD_EXPIRES_MINUTES_MAX, isCardId, parseDecision, parseTemplates, type CardTemplate, type WayDecision } from '../factories/factory-cards.ts';
import { parseCompose, parseRequire, type CardRequire, type ComposeRule } from '../factories/factory-card-compose.ts';
export { COMMAND_INPUT_HELP } from './workflow-command-input.ts';

// ---- bounds (design section 14; changed only with the doc) -----------------------------------------------------------

/** Stages in a workflow. */
export const WORKFLOW_STAGES_MAX = 40;
export const WORKFLOW_NAME_MAX = 80;
export const STAGE_NAME_MAX = 80;
/** A stage's prompt (a gate's question). */
export const STAGE_PROMPT_MAX = 8_000;
/** A command stage's command. */
export const STAGE_COMMAND_MAX = 2_000;
/** A transition's `when`, which the agent reads and Kestrel never reasons about. */
export const WHEN_MAX = 300;
/** Ways out of one stage. */
export const STAGE_TO_MAX = 8;
export const RETRIES_MAX = 5;
export const DEFAULT_RETRIES = 1;
export const STAGE_MINUTES_MAX = 24 * 60;
export const DEFAULT_SESSION_MINUTES = 60;
export const DEFAULT_COMMAND_MINUTES = 10;
/** Computers a workflow names, in order. */
export const FACTORY_COMPUTERS_MAX = 8;
/** A computer's id or name in `on`, and one written as its name with its id behind it. */
const COMPUTER_REF_MAX = 80;
const COMPUTER_LABEL_MAX = 200;
export const WORKFLOW_INPUTS_MAX = 8;
/** The workflow's limits: stage runs in one run (a loop counts each time round) and its minutes. */
export const LIMIT_STAGES_MAX = 200;
export const DEFAULT_LIMIT_STAGES = 20;
export const LIMIT_MINUTES_MAX = 7 * 24 * 60;
export const DEFAULT_LIMIT_MINUTES = 8 * 60;
/** The JSON text of a definition, before it is read. */
export const WORKFLOW_TEXT_MAX = 200_000;

/**
 * The request actions as an agent is told them, worded once, as part of the format (`WORKFLOW_FORMAT_WORDS`);
 * shared/request-actions.ts says which step carries each out.
 */
export const REQUEST_ACTION_WORDS =
  'An action stage, {"action": "<name>"}, is a step Kestrel itself carries out on the run\'s branch (its lead session\'s, which every role stage of the run works in), exactly as the built-in pull request workflow does: open-draft or open-request (pushes the branch, never forced and never a base branch, and opens the request with text written from its commits; an open one is taken instead), mark-ready, review (an adversarial review, in rounds), watch-ci (Autopilot fixes failing checks), merge-when-green (Autopilot merges once the host says the request is ready; nothing merges without this stage), wait-for-merge (waits for a person to merge it), watch-base-pipeline (watches the target branch after the merge), mark-complete. A step done passes by the stage\'s pass way; a closed request or a failure stops the run with the reason, and a stopped Autopilot holds it, saying why.';

/** A workflow stage as an agent is told it, worded once, as part of the format (shared/workflow-chain.ts has its bounds). */
export const WORKFLOW_STAGE_WORDS = `A workflow stage, {"workflow": "<id or name of another workflow of the same factory>", "project": "<a repository key; this run's project when left out>", "options": {answers to its options}, "waits": true or false}, starts a run of that workflow led by the same session, with what came into this run and where it got to (the stage's prompt, when it has one, goes in front): with waits true (the default) this run waits and passes when that run ends, or fails when it stops; with waits false it hands over and goes on at once. A workflow never starts itself or one that comes back to it, runs started this way go at most ${CHAIN_DEPTH_MAX} deep, and the pull request workflow is never started this way.`;

/** A request stage as an agent is told it, worded once, as part of the format (shared/factory-requests.ts has its bounds). */
export const FACTORY_REQUEST_WORDS = `A request stage, {"factory": "<id or name of another factory of the account>", "project": "<one of that factory's repository keys, when it is about one>", "waits": true or false}, asks that factory for what the stage's prompt says (required), with what came into this run and where it got to: it arrives there and that factory's foreman routes it to its own workflow, agents and gates; nothing in the request chooses inside it. With waits true (the default) this run waits and passes when that factory's work finished, or fails when it stopped, could not start or was declined; with waits false it asks and goes on. Never The Nest or this run's own factory (use a workflow stage there); one run sends at most ${REQUESTS_PER_RUN} requests, and runs started by other runs, across factories too, go at most ${CHAIN_DEPTH_MAX} deep.`;

/** Factory Cards as an agent is told them, worded once, as part of the format (docs/designs/factory-cards.md). */
export const CARD_WORDS = 'Optionally cards: { <id>: { title, summary?, slots: { <id>: { kind: text|value|digest|time|number|list|metrics|table|risk|evidence|diff|chart, label, required?, columns (a table\'s) } }, blocks: [{ type: heading|text|fact|scope|metrics|table|risk|evidence|diff|chart, from: <slot> or its own static words }], plan?: <digest slot>, expires?: <time slot> } }, or the name of a template in the factory\'s card library: nothing in a card runs, links or styles, and every string is plain text. A role or agent stage with "card": { "template" } reports that card\'s data with stage_report\'s card. A gate with "card": { "template", "from": <that stage>, "expiresMinutes"? } shows it as a decision card: every way of it takes "decision": { "role": approve|revise|decline, "note": none|optional|required }, and Kestrel itself snapshots what was shown and holds an approval to it. A stage with "requires": <that gate> runs only under an approval of the data shown, unchanged and unexpired. Or, with no template: a role or agent stage with "card": { "compose": true } (or { "compose": { "blocks"?: [types], "maxBlocks"? } }) builds its card when it reports, laying out those native blocks as its findings call for and proposing actions ({ operation, label, rationale, evidence? }); a gate with "card": { "from": <that stage> } shows it, and each way\'s decision may name the "operation" it authorizes (its stage id when not said) and, for a way that approves, "require": { plan?, expires?, evidence?, blocks? } minima. An approving way is offered only when the stage proposed its operation and the minima hold, wherever on the card they are shown; a way that does not approve is always offered; a proposal no way authorizes is shown only as a recommendation, with no control.';

/**
 * The definition format as an agent is told it, worded once: `workflow_propose`'s description and the drafting session's
 * block (shared/factory-draft.ts) both say this.
 */
export const WORKFLOW_FORMAT_WORDS = `The definition is JSON: name, start, stages (each with does: one of role, agent, action, workflow, factory, command or gate; prompt; to: the next stages, each with when, and on "pass" or "fail" where it is a way for a result, and on a way to "end" optionally as "failed" so the run ends as a failure (use it where a handled failure, such as a fail way to an investigation, still reaches the end) or as "done" so it ends as a success even though a stage failed on the way (use it where the failure was dealt with, such as a review whose findings were fixed and passed by a second review stage); retries, minutes, same; and on a role or agent stage optionally preset: the id of a preset from Settings → Models & roles → Who does what that its session runs on, with the agent's or role's instructions unchanged; when that preset cannot run, the stage runs on the agent's own runner and fallbacks, or the role's), limits (stages, minutes), and optionally project, on (the computers that may run it, in order, each by its name; Kestrel keeps which computer it is, so renaming it later changes nothing), quiet and archiveOnSuccess. Set archiveOnSuccess to true to archive sessions created by a successful run. The session that requested it stays open. A scheduled run that ends as failed keeps its worktree so Retry stage can go on in it, for as long as the user set in Settings → Git (7 days unless changed). Set keepFailedRunDays (0 to 90, or "always" to keep it until the user removes it) to override that for this workflow: 0 keeps only the run's report and history, which suits a check that runs often. Set quiet to true to suppress successful completion notices while keeping failures and requests for input. A command can read and write the factory store with kestrel store. Session stages can use the store tools, list tickets with ticket_list, and send run_note to active runs in the same factory. A factory input can collect arrivals into the store for later runs. Optionally options: fields whoever starts a run answers (each { id, label, kind: choice, choices, toggle, text or number, values, default, required }, and each of values { id, label }, its id any one line of text such as "4.1"); a gate may carry a form of the same fields; a stage may carry only, and a way out if, a condition over the answers ({ field, equals | includes | on | answered }, or all / any / not of those; a gate's field is "stage.field", what a session stage came to is "stage.outcome", "stage.sentBack", "stage.failures", what a stage hands over is "stage.output"). ${TEXT_FIELD_WORDS} ${CARD_WORDS} The start stage may be a command. A command stage may set "endSuccessfullyOn": [10] to finish the run successfully on those exit codes (distinct integers from 1 to 125. Choose codes from 3 to 125 for scripts). Exit 0 follows the pass way and other nonzero codes still fail. Commands run in the lead’s worktree or its plain project folder. At most ${WORKFLOW_STAGES_MAX} stages. A definition that does not parse, or where some answers leave a stage with no way out, is refused before any card, naming the place and the reason. ${REQUEST_ACTION_WORDS} ${WORKFLOW_STAGE_WORDS} ${FACTORY_REQUEST_WORDS} ${STEP_ACTION_WORDS} ${COMMAND_INPUT_WORDS} ${COMMAND_SECRETS_WORDS} ${COMMAND_ENV_WORDS} ${COMMAND_ARTIFACTS_WORDS} ${OUTPUTS_WORDS} ${FAIL_WAYS_WORDS} ${AFTER_WORDS} ${FORMAT_WORDS}`;

/** The end of a run, as a transition names it. */
export const END = 'end';

/** A way sent somewhere else: only a way to the end says how the run ends, so `as` goes when it leaves the end. */
export function retargetWay<T extends Pick<StageTo, 'stage' | 'as'>>(way: T, stage: string): T {
  if (stage === END || way.as === undefined) return { ...way, stage };
  const { as: _as, ...rest } = way;
  return { ...rest, stage } as T;
}

/**
 * What Kestrel itself may carry out at a stage, by name (design section 6): the pull request workflow's steps, carried
 * out by the request modules (pull-requests/pr-actions.ts, pull-requests/request-actions.ts), and the pre-made steps,
 * which take parameters beside `action` (shared/workflow-steps.ts; carried out by workflows/step-actions.ts). Each is
 * carried out by a module the runner is given (`WorkflowActions` in workflows/runner.ts); a run no module handles
 * stops at the stage with the reason.
 */
export const WORKFLOW_ACTIONS = ['open-draft', 'open-request', 'mark-ready', 'review', 'watch-ci', 'merge-when-green', 'wait-for-merge', 'watch-base-pipeline', 'mark-complete', 'propose-ticket-move', 'notify', 'ticket-comment', 'create-ticket', 'request-comment', 'request-label', 'wait', 'store', 'followup'] as const;
export type WorkflowAction = (typeof WORKFLOW_ACTIONS)[number];
export const isWorkflowAction = (value: unknown): value is WorkflowAction => (WORKFLOW_ACTIONS as readonly unknown[]).includes(value);

/** What starts a run (design section 7); each kind's shape is read by shared/workflow-input.ts `readInput`. */
export const WORKFLOW_INPUT_KINDS = ['session', 'schedule', 'ticket', 'pull-request', 'hook', 'slack'] as const;
export type WorkflowInputKind = (typeof WORKFLOW_INPUT_KINDS)[number];
export interface WorkflowInput {
  kind: WorkflowInputKind;
  /** Whatever else the input says, kept as written (each kind is read by its own part when it is built). */
  [key: string]: unknown;
}

// ---- the document ----------------------------------------------------------------------------------------------------

/**
 * A stage that starts a run of another workflow of the same factory (Matt, 2026-12-12: "One workflow should also be able
 * to route to another"; shared/workflow-chain.ts): the target by id, the project it works in (a repository key; this
 * run's when absent), answers to its options, and whether this run waits for its outcome (`waits`) or hands over.
 */
export interface WorkflowCall {
  workflow: string;
  project?: string;
  options?: Answers;
  waits: boolean;
}
/**
 * A stage that asks another factory of the account for something (Matt, 2026-12-12; shared/factory-requests.ts): the
 * target by id, the project it concerns (a repository key of that factory's, optional), and whether this run waits for
 * the outcome. What is asked is the stage's prompt, with what came into this run and where it got to.
 */
export interface FactoryCall {
  factory: string;
  project?: string;
  waits: boolean;
}
/** An action stage: the action, and a pre-made step's parameters beside it (shared/workflow-steps.ts). */
export type ActionDoes = { action: WorkflowAction } & StepParams;
export type StageDoes = { role: string } | { agent: string } | ActionDoes | { command: string } | { gate: true } | WorkflowCall | FactoryCall;
export const STAGE_KINDS = ['role', 'agent', 'action', 'command', 'gate', 'workflow', 'request'] as const;
export type StageKind = (typeof STAGE_KINDS)[number];

/**
 * A way out of a stage. `on: 'fail'` is where a failure goes instead of being tried again (a command's unhandled non-zero exit, a
 * session's failed report, a verify stage's failed claim); `on: 'pass'` is where a command, action or verify stage goes
 * when it passed, and one without `on` is a pass's way too. A session stage chooses among them with `stage_report`.
 */
export const WAY_OUTCOMES = ['pass', 'fail'] as const;
export type WayOutcome = (typeof WAY_OUTCOMES)[number];

/**
 * How a way to the end ends the run. Left out, reaching the end is a success; `failed` ends it as a failure (Matt,
 * 2026-12-17): a failure the workflow handled (a fail way to an investigation, then the end) still ends failed, is drawn
 * so and is told even when the workflow is quiet. `done` says the run succeeded whatever failed on the way (2026-12-28): a
 * review that sent work back, fixed and passed by another review stage. Left out, a run past a stage whose last visit
 * failed is still read as a failure (`endingOf`).
 */
export const END_AS = ['failed', 'done'] as const;
export type EndAs = (typeof END_AS)[number];

export interface StageTo {
  stage: string;
  when: string;
  on?: WayOutcome;
  /** On a way to the end: how the run ends, said outright. */
  as?: EndAs;
  /**
   * Offered only while this holds for the run's answers (shared/workflow-conditions.ts): to a session's
   * `stage_report`, on a gate's card, and to the engine's own pick for an action or command. On a failure way: each but
   * the last has one, and a failure takes the first that is open (workflow-ways.ts `failWay`).
   */
  if?: Condition;
  /** On a card gate: what choosing this way decides (docs/designs/factory-cards.md). */
  decision?: WayDecision & {
    /** On a gate showing a composed card: the operation this way authorizes (its stage id when not said). */
    operation?: string;
    /** On a gate showing a composed card: what the operation needs on the card before it is offered. */
    require?: CardRequire;
  };
}

/** A stage's card: a report card on a session stage, a decision card (filled from `from`) on a gate. */
export interface StageCard {
  /** The card template it reports or shows; absent when the stage composes its card (or the gate shows a composed one). */
  template?: string;
  /** A session stage that composes its card when it reports, from native blocks, with no template (section 8). */
  compose?: ComposeRule;
  from?: string;
  expiresMinutes?: number;
}

export interface WorkflowStage {
  name: string;
  does: StageDoes;
  prompt: string;
  /** The stage whose session this one carries on in, or null for a session of its own. */
  same: string | null;
  retries: number;
  timeoutMinutes: number;
  to: StageTo[];
  /**
   * A session stage that may read and may not edit files or run commands. Only for a run an input started, whose
   * lead runs in Auto: a stage marked so runs read-only (workflows/inputs/intake.ts).
   */
  readOnly?: true;
  /**
   * A role or agent stage's "Runs on" (the user's decision, 2026-12-20; Factories design, section 15, "A stage's Runs on
   * preset"): the id of a Who does what preset its session runs on, with the agent's or role's instructions unchanged.
   * When it cannot run there (gone, not connected, out of usage), the stage runs as it would without it. Absent: as before.
   */
  preset?: string;
  /**
   * The stage this one is drawn as part of when it comes straight after it on a run's way (or after another stage
   * part of the same one): a continuation of it, not a step of its own (`isPartOfAbove` in shared/workflow-run.ts).
   */
  partOf?: string;
  /** Entered only while this holds for the run's answers; otherwise passed through by its pass way, and the history says why. */
  only?: Condition;
  /** A gate's form: fields the person fills in with their answer, kept on the run under the gate's id. */
  form?: Field[];
  /** Its Factory Card (docs/designs/factory-cards.md). */
  card?: StageCard;
  /** A card gate whose approval, of the data it showed, unchanged and unexpired, this stage runs under. */
  requires?: string;
  /** A command stage's Vault secrets: each environment variable and the Vault secret key it is filled from (shared/command-secrets.ts). */
  secrets?: Record<string, string>;
  /** A command stage's artifacts: names of the factory's, written into its private folder before it runs (shared/command-artifacts.ts). */
  artifacts?: string[];
  /** A command stage's environment variables, each a text whose `{{ref}}`s are filled in when it runs (workflow-env.ts). */
  env?: Record<string, string>;
  /** The values a role, agent or command stage hands over when it passes, kept on the run under its id (workflow-outputs.ts). */
  outputs?: Field[];
  /** Command exit codes that pass this stage and end the run without taking a way. */
  endSuccessfullyOn?: number[];
  /** What Kestrel does once the stage's work is over, in order, before the run goes on (workflow-after.ts). */
  after?: AfterStep[];
}

export interface WorkflowLimits {
  stages: number;
  minutes: number;
}

/**
 * Whether a workflow runs on a computer: the one rule every place that asks goes by. A standalone installation has only
 * one computer. `on` holds ids; one saved before that, and not read yet by a computer that could, still names its own.
 */
export function workflowRunsOn(on: readonly string[], id: string, names: readonly string[]): boolean {
  return id === 'local' || !on.length || on.some(target => isComputerRef(target, id, names));
}

/** This computer's place in a workflow's order, by the same rule; -1 when it is not one of its computers. */
export const workflowPlace = (on: readonly string[], id: string, names: readonly string[]): number =>
  id === 'local' || !on.length ? 0 : on.findIndex(target => isComputerRef(target, id, names));

export interface Workflow {
  name: string;
  /** Every project, or the one whose repository key this is. */
  project: 'all' | string;
  /** Successful runs finish without a notification. */
  quiet?: boolean;
  /** Archive sessions the run created after a successful finish. */
  archiveOnSuccess?: boolean;
  /** Days a scheduled run that ended as failed keeps its worktree for Retry stage (0: none; `always`: until somebody removes it); absent: the account's setting. */
  keepFailedRunDays?: FailedRunKeepTime;
  /** The computers that may run it, by id and in order (computers/account-computers.ts); none means whichever computer it is started on. */
  on: string[];
  start: string;
  /** What whoever starts a run answers (the person, an agent, the foreman, a pinned input's saved answers). */
  options?: Field[];
  stages: Record<string, WorkflowStage>;
  limits: WorkflowLimits;
  /** The card templates its stages use, copied in when it was saved: a run draws the version it started with. */
  cards?: Record<string, CardTemplate>;
}

/** Another workflow of the same factory, as a workflow stage is checked against it. */
export interface KnownWorkflow {
  id: string;
  name: string;
  options: readonly Field[];
  /** The workflows its own stages start, by id: what a cycle is looked for in. */
  starts: readonly string[];
}

/** Another factory of the account, as a request stage is checked against it. */
export interface KnownFactory {
  id: string;
  name: string;
  /** Its projects, by repository key. */
  projects: readonly string[];
}

/** What a definition is checked against: the account's roles and agents. */
export interface WorkflowKnown {
  roles: readonly RoleDef[];
  /** `role`: the role an agent fills by default, where it is known. */
  agents: readonly { id: string; name: string; role?: string }[];
  /**
   * The other workflows of the factory it is saved in, for its workflow stages; absent where they are not known (a stored
   * definition read back), where only the shape is checked and run time checks the rest.
   */
  workflows?: readonly KnownWorkflow[];
  /** Its own id when it is a new version of one: a stage may not start it, nor one that comes back to it. */
  self?: string;
  /** The account's other factories (not The Nest, not this one), for its request stages; absent where they are not known. */
  factories?: readonly KnownFactory[];
  /** The factory it is saved in, which a request stage never asks. */
  home?: { id: string; name: string };
  /** A workflow built into Kestrel, which a stage never starts. */
  builtIn?: (id: string) => boolean;
  /**
   * Take a role or agent by its id as written, without looking for it: a stored definition read back, or one arriving
   * from another computer whose book may name an agent this one has not received yet. Run time checks it again.
   */
  lenient?: boolean;
  /** It is an agent's proposal or draft: a field that fills a message and has no size is made several lines (workflow-message-fields.ts). */
  proposed?: boolean;
  /** The factory's card library, which a stage's `card.template` may name; copied into the definition when it is saved. */
  cards?: Readonly<Record<string, CardTemplate>>;
  /**
   * Who does what's presets, which a stage's `preset` names (by id, or by name, kept as its id); absent where they are
   * not known, where a stage's preset is taken as written and run time looks for it.
   */
  presets?: readonly { id: string; name: string }[];
  /** The account's computers, which `on` names and is kept by the id of; absent where they are not known, where it is taken as written. */
  computers?: AccountComputers;
  /** What the version it replaces names in `on`, which may stay though it means no computer now. */
  keptComputers?: readonly string[];
  /** The account's channels, which a notify stage names; absent where they are not known, where sending checks it. */
  channels?: readonly { name: string; kind: string }[];
}

/** What a stored definition is read back with: its shape is checked, its roles and agents are not. */
export const STORED: WorkflowKnown = { roles: [], agents: [], lenient: true };

/**
 * A definition read: the workflow, and the inputs a definition stored before inputs moved to the factory still names
 * (`legacyInputs`, a session's left out), which the factories move once (factories/service.ts `moveInputs`); or the problem.
 */
export type ParsedWorkflow = { ok: true; workflow: Workflow; legacyInputs: WorkflowInput[] } | { ok: false; problem: string; path?: string };

/** Why a definition being saved may not name inputs: they belong to its factory now. */
export const INPUTS_MOVED =
  "what starts work belongs to the factory now, not to a workflow: leave \"inputs\" out, and add the input to the factory (its schedule, tickets, review requests or incoming addresses), sending it to this workflow or to the foreman.";

export const stageKind = (does: StageDoes): StageKind => ('role' in does ? 'role' : 'agent' in does ? 'agent' : 'action' in does ? 'action' : 'command' in does ? 'command' : 'workflow' in does ? 'workflow' : 'factory' in does ? 'request' : 'gate');
/** A stage Kestrel itself carries out, whose result passes it or not: an action, starting another workflow's run, or asking another factory. */
export const isCarriedOut = (kind: StageKind): boolean => kind === 'action' || kind === 'workflow' || kind === 'request';
/** A stage that is a session (role or agent): it ends with `stage_report`. */
export const isSessionStage = (stage: Pick<WorkflowStage, 'does'>): boolean => {
  const kind = stageKind(stage.does);
  return kind === 'role' || kind === 'agent';
};

// ---- reading ---------------------------------------------------------------------------------------------------------

const STAGE_ID = /^[A-Za-z][\w-]{0,39}$/;
const obj = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

class Problem extends Error {
  readonly path?: string;
  constructor(message: string, path?: string) {
    super(message);
    this.path = path;
  }
}
const fail = (where: string, what: string): never => {
  throw new Problem(`${where}: ${what}`, where);
};

function wholeIn(value: unknown, where: string, min: number, max: number, fallback: number): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) fail(where, `a whole number from ${min} to ${max}.`);
  return value as number;
}

function boundedText(value: unknown, where: string, max: number, required: boolean): string {
  if (value !== undefined && value !== null && typeof value !== 'string') fail(where, 'write it as text.');
  const t = text(value);
  if (required && t.length === 0) fail(where, 'it is missing.');
  if (t.length > max) fail(where, `at most ${max} characters (it has ${t.length}).`);
  if (holdsKey(t)) fail(where, 'it looks like it holds a secret (a key or a token). A workflow never holds one: name where it is kept instead.');
  return t;
}

function readDoes(value: unknown, where: string, known: WorkflowKnown): StageDoes {
  if (!obj(value)) return fail(where, 'say what the stage does: { "role" }, { "agent" }, { "action" }, { "command" }, { "workflow" }, { "factory" } or { "gate": true }.');
  const doesKeys = STAGE_KINDS.map(kind => kind === 'request' ? 'factory' : kind);
  const keys = Object.keys(value).filter((k) => (doesKeys as readonly string[]).includes(k));
  if (keys.length !== 1) return fail(where, 'a stage does exactly one of role, agent, action, command, workflow, factory or gate.');
  const key = keys[0];
  if (key === 'role') {
    const name = boundedText(value.role, `${where}.role`, 80, true);
    if (known.lenient) return { role: name };
    const role = roleNamed(name, known.roles);
    if (!role) return fail(`${where}.role`, `there is no role "${name}". The roles are: ${known.roles.map((r) => r.name).join(', ')}.`);
    return { role: role.id };
  }
  if (key === 'agent') {
    const name = boundedText(value.agent, `${where}.agent`, 80, true);
    if (known.lenient) return { agent: name };
    const agent = known.agents.find((a) => a.id === name) ?? known.agents.find((a) => a.name.toLowerCase() === name.toLowerCase());
    if (!agent) return fail(`${where}.agent`, known.agents.length > 0 ? `there is no agent "${name}". The agents are: ${known.agents.map((a) => a.name).join(', ')}.` : `there is no agent "${name}": the account has no agents yet.`);
    return { agent: agent.id };
  }
  if (key === 'action') {
    if (!isWorkflowAction(value.action)) return fail(`${where}.action`, `there is no action "${String(value.action)}". The actions are: ${WORKFLOW_ACTIONS.join(', ')}.`);
    if (!isStepAction(value.action)) return { action: value.action };
    try {
      const params = readStepParams(value.action, value, where, known.home?.id === NEST_ID);
      const problem = value.action === 'notify' && known.channels ? notifyChannelProblem(params, known.channels) : null;
      if (problem) throw new StepProblem(`${where}.${problem.field}`, problem.problem);
      return { action: value.action, ...params };
    } catch (error) {
      if (error instanceof StepProblem) throw new Problem(error.message, error.where);
      throw error;
    }
  }
  if (key === 'command') return { command: boundedText(value.command, `${where}.command`, STAGE_COMMAND_MAX, true) };
  if (key === 'workflow') return readCall(value, where, known);
  if (key === 'factory') return readRequest(value, where, known);
  // A gate that shows a decision card is written { "gate": "card" } in the stored text (`workflowText`), so a Kestrel from
  // before Factory Cards refuses the whole definition instead of running it as a plain gate without its snapshot.
  if (value.gate !== true && value.gate !== 'card') return fail(`${where}.gate`, 'write { "gate": true }; the question is the stage\'s prompt and its choices are its "to".');
  return { gate: true };
}

function readCall(value: Record<string, unknown>, where: string, known: WorkflowKnown): WorkflowCall {
  const named = boundedText(value.workflow, `${where}.workflow`, 80, true);
  if (known.builtIn?.(named)) fail(`${where}.workflow`, `"${named}" is built into Kestrel and is not started by another workflow.`);
  const target = known.workflows ? (known.workflows.find((w) => w.id === named) ?? known.workflows.find((w) => w.name.toLowerCase() === named.toLowerCase())) : undefined;
  if (known.workflows && !known.lenient && !target) {
    fail(`${where}.workflow`, known.workflows.length > 0 ? `there is no workflow "${named}" in this factory. Its workflows are: ${known.workflows.map((w) => `${w.name} (${w.id})`).join(', ')}.` : `there is no workflow "${named}" in this factory: it has no other workflows yet.`);
  }
  const id = target?.id ?? named;
  if (known.self && id === known.self) fail(`${where}.workflow`, 'a workflow cannot start itself: loop back to one of its own stages instead.');
  const project = value.project === undefined || value.project === null ? undefined : boundedText(value.project, `${where}.project`, 300, true);
  if (value.waits !== undefined && typeof value.waits !== 'boolean') fail(`${where}.waits`, 'write true (this run waits for the other run\'s outcome) or false (it hands over and goes on).');
  let options: Answers | undefined;
  if (value.options !== undefined && value.options !== null) {
    if (!obj(value.options)) fail(`${where}.options`, 'give the answers as an object, each option\'s id with its answer.');
    if (holdsKey(JSON.stringify(value.options))) fail(`${where}.options`, 'it looks like it holds a secret (a key or a token). A workflow never holds one: name where it is kept instead.');
    // Checked now against the target's options where it is known; what is left out is asked for when the run starts.
    const read = target ? checkAnswers(target.options, value.options, `${where}.options`, true) : null;
    if (read && !read.ok) throw new Problem(read.problem, where);
    options = read && read.ok ? onlyGiven(read.answers, value.options as Record<string, unknown>) : (value.options as Answers);
  }
  return { workflow: id, ...(project ? { project } : {}), ...(options && Object.keys(options).length > 0 ? { options } : {}), waits: value.waits !== false };
}

function readRequest(value: Record<string, unknown>, where: string, known: WorkflowKnown): FactoryCall {
  const named = boundedText(value.factory, `${where}.factory`, 80, true);
  if (named === NEST_ID || named.toLowerCase() === NEST_NAME.toLowerCase()) fail(`${where}.factory`, NEST_TAKES_NO_REQUESTS);
  if (known.home && (named === known.home.id || named.toLowerCase() === known.home.name.toLowerCase())) fail(`${where}.factory`, OWN_FACTORY_REFUSAL);
  const target = known.factories ? (known.factories.find((f) => f.id === named) ?? known.factories.find((f) => f.name.toLowerCase() === named.toLowerCase())) : undefined;
  if (known.factories && !known.lenient && !target) fail(`${where}.factory`, notAFactoryRefusal(named, known.factories.map((f) => f.name)));
  const project = value.project === undefined || value.project === null ? undefined : boundedText(value.project, `${where}.project`, 300, true);
  if (project && target && !target.projects.includes(project)) fail(`${where}.project`, projectNotThereRefusal(project, target.name));
  if (value.waits !== undefined && typeof value.waits !== 'boolean') fail(`${where}.waits`, 'write true (this run waits for the other factory\'s outcome) or false (it asks and goes on).');
  return { factory: target?.id ?? named, ...(project ? { project } : {}), waits: value.waits !== false };
}

/** The answers as written, checked: what the defaults filled in is the target's to fill when the run starts. */
const onlyGiven = (answers: Answers, given: Record<string, unknown>): Answers => Object.fromEntries(Object.entries(answers).filter(([id]) => id in given));

function readTo(value: unknown, where: string, kind: StageKind): StageTo[] {
  if (!Array.isArray(value) || value.length === 0) return fail(where, kind === 'gate' ? 'a gate needs at least one choice: list them in "to".' : 'say where the work goes next: at least one { "stage", "when" }, or { "stage": "end" }.');
  if (value.length > STAGE_TO_MAX) return fail(where, `at most ${STAGE_TO_MAX} ways out of a stage.`);
  const seen = new Set<string>();
  return value.map((raw, i) => {
    const at = `${where}[${i}]`;
    if (!obj(raw)) return fail(at, 'write it as { "stage", "when" }.');
    const stage = boundedText(raw.stage, `${at}.stage`, 40, true);
    const when = boundedText(raw.when, `${at}.when`, WHEN_MAX, value.length > 1 || kind === 'gate');
    if (raw.on !== undefined && !(WAY_OUTCOMES as readonly unknown[]).includes(raw.on)) fail(`${at}.on`, 'write "pass" or "fail".');
    if (raw.on !== undefined && kind === 'gate') fail(`${at}.on`, 'a gate is answered, so it has no pass or failure: leave "on" out.');
    if (raw.as !== undefined && raw.as !== null) {
      if (!(END_AS as readonly unknown[]).includes(raw.as)) fail(`${at}.as`, 'write "failed" (the run ends as a failure) or "done" (it ends as a success, whatever failed on the way), or leave "as" out.');
      if (stage !== END) fail(`${at}.as`, 'only a way to "end" says how the run ends.');
    }
    const id = `${stage}|${raw.on ?? ''}`;
    if (seen.has(id)) fail(`${at}.stage`, `"${stage}" is named twice here.`);
    seen.add(id);
    let decision: StageTo['decision'];
    if (raw.decision !== undefined && raw.decision !== null) {
      if (kind !== 'gate') fail(`${at}.decision`, 'only a gate\'s way decides something.');
      const { operation, require, ...plain } = obj(raw.decision) ? raw.decision : { operation: undefined, require: undefined };
      const read = parseDecision(obj(raw.decision) ? plain : raw.decision, `${at}.decision`);
      if (!read.ok) throw new Problem(read.problem, read.path);
      decision = read.value;
      if (operation !== undefined && operation !== null) {
        if (!isCardId(operation)) fail(`${at}.decision.operation`, 'an operation id: a letter, then up to 39 letters, digits, - or _.');
        decision = { ...decision, operation: operation as string };
      }
      if (require !== undefined && require !== null) {
        const req = parseRequire(require, `${at}.decision.require`);
        if (!req.ok) throw new Problem(req.problem, req.path);
        if (decision.role !== 'approve') fail(`${at}.decision.require`, 'only a way that approves has minima: a card can always be sent back or declined.');
        decision = { ...decision, require: req.value };
      }
    }
    return { stage, when, ...(raw.on === 'pass' || raw.on === 'fail' ? { on: raw.on } : {}), ...(raw.as === 'failed' || raw.as === 'done' ? { as: raw.as } : {}), ...(decision ? { decision } : {}) };
  });
}

function readStage(id: string, value: unknown, known: WorkflowKnown): WorkflowStage {
  const where = `stages.${id}`;
  if (!obj(value)) return fail(where, 'write the stage as an object.');
  const later = laterKeyProblem(value, LATER_STAGE_KEYS, where);
  if (later) throw new Problem(later.problem, later.path);
  const does = readDoes(value.does, `${where}.does`, known);
  const kind = stageKind(does);
  const session = kind === 'role' || kind === 'agent';
  const same = value.same === undefined || value.same === null ? null : boundedText(value.same, `${where}.same`, 40, true);
  if (same !== null && !session) fail(`${where}.same`, 'only a role or agent stage carries on in another stage\'s session.');
  const secrets = secretsOf(value.secrets, where, kind);
  if (obj(value.does) && value.does.gate === 'card' && !(obj(value.card) && value.card.from !== undefined && value.card.from !== null)) fail(`${where}.does.gate`, '{ "gate": "card" } is a gate that shows a decision card: give it "card": { "from" } (and "template" when it shows a template\'s card), or write { "gate": true }.');
  return {
    name: boundedText(value.name ?? id, `${where}.name`, STAGE_NAME_MAX, true),
    does,
    prompt: boundedText(value.prompt, `${where}.prompt`, STAGE_PROMPT_MAX, session || kind === 'gate' || kind === 'request' || ('action' in does && stepSendsPrompt(does.action))),
    same,
    retries: wholeIn(value.retries, `${where}.retries`, 0, RETRIES_MAX, kind === 'gate' ? 0 : DEFAULT_RETRIES),
    timeoutMinutes: wholeIn(value.timeoutMinutes, `${where}.timeoutMinutes`, 1, STAGE_MINUTES_MAX, kind === 'command' || kind === 'action' ? DEFAULT_COMMAND_MINUTES : kind === 'workflow' || kind === 'request' ? STAGE_MINUTES_MAX : DEFAULT_SESSION_MINUTES),
    to: readTo(value.to, `${where}.to`, kind),
    ...readOnlyOf(value.readOnly, where, session),
    ...presetOf(value.preset, where, session, known),
    ...(value.partOf === undefined || value.partOf === null ? {} : { partOf: boundedText(value.partOf, `${where}.partOf`, 40, true) }),
    ...formOf(value.form, where, kind),
    ...cardOf(value.card, where, kind),
    ...(value.requires === undefined || value.requires === null ? {} : { requires: boundedText(value.requires, `${where}.requires`, 40, true) }),
    ...secrets,
    ...artifactsOf(value.artifacts, where, kind),
    ...envOf(value.env, where, kind, secrets.secrets),
    ...outputsOf(value.outputs, where, does, known),
    ...successfulExitsOf(value.endSuccessfullyOn, where, kind),
    ...afterOf(value.after, id, known),
  };
}

function afterOf(value: unknown, id: string, known: WorkflowKnown): { after?: AfterStep[] } {
  try {
    const after = readAfter(value, id, { nest: known.home?.id === NEST_ID, channels: known.channels });
    return after ? { after } : {};
  } catch (error) {
    if (error instanceof StepProblem) throw new Problem(error.message, error.where);
    throw error;
  }
}

function successfulExitsOf(value: unknown, where: string, kind: StageKind): { endSuccessfullyOn?: number[] } {
  if (value === undefined || value === null) return {};
  const at = `${where}.endSuccessfullyOn`;
  if (kind !== 'command') return fail(at, 'only a command stage has exit codes.');
  if (!Array.isArray(value)) return fail(at, 'give a list of exit codes.');
  const codes = new Set<number>();
  for (const [i, code] of value.entries()) {
    if (!Number.isInteger(code) || code < 1 || code > 125) return fail(`${at}[${i}]`, 'give an integer from 1 to 125. Exit 0 follows the pass way. Codes 126 and above are excluded because shells use them for execution errors and signals.');
    if (codes.has(code)) return fail(`${at}[${i}]`, 'give each exit code only once.');
    codes.add(code);
  }
  return codes.size ? { endSuccessfullyOn: [...codes] } : {};
}

function artifactsOf(value: unknown, where: string, kind: StageKind): { artifacts?: string[] } {
  if (value === undefined || value === null) return {};
  const at = `${where}.artifacts`;
  if (kind !== 'command') return fail(at, 'only a command stage is given artifacts; a session stage reads what it wants with artifact_read.');
  const read = commandArtifactsOf(value);
  if ('problem' in read) return fail(read.at === undefined ? at : `${at}.${read.at}`, read.problem);
  return read.names.length ? { artifacts: read.names } : {};
}

function envOf(value: unknown, where: string, kind: StageKind, secrets: Record<string, string> | undefined): { env?: Record<string, string> } {
  const read = readEnv(value, where, kind, secrets);
  if (!read.ok) throw new Problem(read.problem, read.path);
  return read.env ? { env: read.env } : {};
}

function outputsOf(value: unknown, where: string, does: StageDoes, known: WorkflowKnown): { outputs?: Field[] } {
  const read = readOutputs(value, where, stageKind(does));
  if (!read.ok) throw new Problem(read.problem, read.path);
  if (!read.outputs) return {};
  const role = 'role' in does ? does.role : 'agent' in does ? known.agents.find((a) => a.id === does.agent)?.role : undefined;
  if (role && !known.lenient && roleNamed(role, known.roles)?.kind === 'verify') fail(`${where}.outputs`, VERIFY_HANDS_OVER_NONE);
  return { outputs: read.outputs };
}

function secretsOf(value: unknown, where: string, kind: StageKind): { secrets?: Record<string, string> } {
  if (value === undefined || value === null) return {};
  const at = `${where}.secrets`;
  if (kind !== 'command') return fail(at, 'only a command stage is given Vault secrets.');
  if (!obj(value)) return fail(at, 'write it as { "ENV_NAME": "Vault secret key" }.');
  const entries = Object.entries(value);
  if (entries.length === 0) return {};
  if (entries.length > COMMAND_SECRETS_MAX) return fail(at, `at most ${COMMAND_SECRETS_MAX} secrets on one stage.`);
  const secrets: Record<string, string> = {};
  for (const [env, key] of entries) {
    const envProblem = envNameProblem(env);
    if (envProblem) fail(`${at}.${env}`, envProblem);
    if (typeof key !== 'string') fail(`${at}.${env}`, 'name the Vault secret key as text.');
    const keyProblem = vaultKeyProblem(key as string);
    if (keyProblem) fail(`${at}.${env}`, keyProblem);
    secrets[env] = key as string;
  }
  return { secrets };
}

function cardOf(value: unknown, where: string, kind: StageKind): { card?: StageCard } {
  if (value === undefined || value === null) return {};
  const at = `${where}.card`;
  if (!obj(value)) return fail(at, 'write it as { "template" } or { "compose": true } (with "from" on a gate).');
  const extra = Object.keys(value).find((k) => !['template', 'compose', 'from', 'expiresMinutes'].includes(k));
  if (extra) fail(`${at}.${extra}`, 'a stage\'s card takes template or compose, from and expiresMinutes.');
  const named = value.template === undefined || value.template === null ? undefined : boundedText(value.template, `${at}.template`, 40, true);
  const template = named ? { template: named } : {};
  if (kind === 'gate') {
    if (value.compose !== undefined) fail(`${at}.compose`, 'a gate shows the card its "from" stage composed: give "compose" to that stage.');
    const from = boundedText(value.from, `${at}.from`, 40, true);
    const expires = value.expiresMinutes === undefined || value.expiresMinutes === null ? undefined : wholeIn(value.expiresMinutes, `${at}.expiresMinutes`, 1, CARD_EXPIRES_MINUTES_MAX, 60);
    return { card: { ...template, from, ...(expires !== undefined ? { expiresMinutes: expires } : {}) } };
  }
  if (kind !== 'role' && kind !== 'agent') return fail(at, 'only a role or agent stage reports a card, and only a gate shows one for a decision.');
  if (value.from !== undefined) fail(`${at}.from`, 'only a gate shows another stage\'s card.');
  if (value.expiresMinutes !== undefined) fail(`${at}.expiresMinutes`, 'only a gate\'s card expires.');
  if (value.compose === undefined || value.compose === null) {
    if (!named) fail(`${at}.template`, 'name the card template it reports, or write "compose": true for a card it builds when it reports.');
    return { card: { template: named! } };
  }
  if (named) fail(`${at}.compose`, 'a stage reports a template\'s card or composes its own, not both.');
  const rule = parseCompose(value.compose, `${at}.compose`);
  if (!rule.ok) throw new Problem(rule.problem, rule.path);
  return { card: { compose: rule.value } };
}

/**
 * The card templates the definition uses: its own `cards`, and those its stages name from the factory's library, copied
 * in. Each stage's card is checked against the stages it names (docs/designs/factory-cards.md, section 3).
 */
function readCards(raw: unknown, stages: Record<string, WorkflowStage>, known: WorkflowKnown): Record<string, CardTemplate> | undefined {
  let own: Record<string, CardTemplate> = {};
  if (raw !== undefined && raw !== null) {
    const read = parseTemplates(raw, 'cards');
    if (!read.ok) throw new Problem(read.problem, read.path);
    own = read.value;
  }
  const used: Record<string, CardTemplate> = {};
  for (const [id, stage] of Object.entries(stages)) {
    const at = `stages.${id}`;
    if (stage.card && (stage.card.compose || (stage.card.from !== undefined && stage.card.template === undefined))) {
      checkComposed(id, stage, stages);
    } else if (stage.card) {
      const name = stage.card.template!;
      // The factory's library wins over a copy the definition carries: the copy is what an earlier save took from it, so
      // saving again takes the library's version now (docs/designs/factory-cards.md, "A factory's library").
      const template = known.cards?.[name] ?? own[name];
      if (!template) fail(`${at}.card.template`, `there is no card template "${name}". ${[...Object.keys(own), ...Object.keys(known.cards ?? {})].length > 0 ? `The templates are: ${[...new Set([...Object.keys(own), ...Object.keys(known.cards ?? {})])].join(', ')}.` : 'Define it in the workflow\'s "cards" or the factory\'s card library.'}`);
      used[name] = template!;
      stage.to.forEach((t, i) => {
        if (t.decision?.operation !== undefined || t.decision?.require !== undefined) fail(`${at}.to[${i}].decision.${t.decision.operation !== undefined ? 'operation' : 'require'}`, 'only a gate showing a composed card offers operations; a template\'s card offers its ways as they are.');
      });
      if (stage.card.from !== undefined) {
        const source = stages[stage.card.from];
        if (!source) fail(`${at}.card.from`, `there is no stage "${stage.card.from}".`);
        if (!isSessionStage(source!)) fail(`${at}.card.from`, `"${stage.card.from}" is not a role or agent stage, so it reports no card.`);
        if (source!.card?.template !== name) fail(`${at}.card.from`, `"${stage.card.from}" does not report the card "${name}": give it "card": { "template": "${name}" }.`);
        const ways = stage.to;
        const missing = ways.findIndex((t) => !t.decision);
        if (missing >= 0) fail(`${at}.to[${missing}].decision`, 'every way of a card gate says what it decides: { "role": "approve" | "revise" | "decline" }.');
        if (ways.every((t) => t.decision!.role === 'approve')) fail(`${at}.to`, 'a card gate offers at least one way that does not approve.');
      }
    } else {
      stage.to.forEach((t, i) => {
        if (t.decision) fail(`${at}.to[${i}].decision`, 'only a gate that shows a card ("card": { "template", "from" }) has decisions.');
      });
    }
    if (stage.requires !== undefined) {
      const gate = stages[stage.requires];
      if (!gate) fail(`${at}.requires`, `there is no stage "${stage.requires}".`);
      if (stage.requires === id) fail(`${at}.requires`, 'a stage cannot require its own approval.');
      if (stageKind(gate!.does) !== 'gate' || !gate!.card) fail(`${at}.requires`, `"${stage.requires}" is not a gate that shows a card.`);
      if (!gate!.to.some((t) => t.decision?.role === 'approve')) fail(`${at}.requires`, `"${stage.requires}" has no way that approves.`);
    }
  }
  const all = { ...Object.fromEntries(Object.entries(own).filter(([name]) => !known.cards?.[name])), ...used };
  return Object.keys(all).length > 0 ? all : undefined;
}

/** A stage that composes its card, or a gate that shows one (docs/designs/factory-cards.md, section 8). */
function checkComposed(id: string, stage: WorkflowStage, stages: Record<string, WorkflowStage>): void {
  const at = `stages.${id}`;
  if (stage.card!.compose) {
    stage.to.forEach((t, i) => {
      if (t.decision) fail(`${at}.to[${i}].decision`, 'only a gate that shows a card ("card": { "from" }) has decisions.');
    });
    return;
  }
  const from = stage.card!.from!;
  const source = stages[from];
  if (!source) fail(`${at}.card.from`, `there is no stage "${from}".`);
  if (!isSessionStage(source!)) fail(`${at}.card.from`, `"${from}" is not a role or agent stage, so it reports no card.`);
  if (!source!.card?.compose) fail(`${at}.card.from`, `"${from}" does not compose a card: give it "card": { "compose": true }, or name the template both show.`);
  const ways = stage.to;
  const missing = ways.findIndex((t) => !t.decision);
  if (missing >= 0) fail(`${at}.to[${missing}].decision`, 'every way of a card gate says what it decides: { "role": "approve" | "revise" | "decline" }.');
  if (ways.every((t) => t.decision!.role === 'approve')) fail(`${at}.to`, 'a card gate offers at least one way that does not approve.');
  const seen = new Map<string, number>();
  ways.forEach((t, i) => {
    const op = t.decision!.operation ?? t.stage;
    if (seen.has(op)) fail(`${at}.to[${i}].decision.operation`, `the operation "${op}" is authorized twice here: each way authorizes its own.`);
    seen.set(op, i);
  });
}

function formOf(value: unknown, where: string, kind: StageKind): { form?: Field[] } {
  if (value === undefined || value === null) return {};
  if (kind !== 'gate') return fail(`${where}.form`, 'only a gate asks with a form.');
  const read = parseForm(value, `${where}.form`);
  if (!read.ok) throw new Problem(read.problem, `${where}.form`);
  return { form: read.fields };
}

function readOnlyOf(value: unknown, where: string, session: boolean): { readOnly?: true } {
  if (value === undefined || value === null || value === false) return {};
  if (value !== true) return fail(`${where}.readOnly`, 'write true, or leave it out.');
  if (!session) return fail(`${where}.readOnly`, 'only a role or agent stage runs read-only.');
  return { readOnly: true };
}

/** A stage's "Runs on" preset, by id; a name the presets know is kept as its id. */
function presetOf(value: unknown, where: string, session: boolean, known: WorkflowKnown): { preset?: string } {
  if (value === undefined || value === null) return {};
  const at = `${where}.preset`;
  if (typeof value !== 'string') return fail(at, 'write it as text: the id of a preset in Settings → Models & roles → Who does what.');
  if (!session) return fail(at, 'only a role or agent stage runs on a preset; leave "preset" out.');
  const named = boundedText(value, at, 80, false);
  if (!named) return {};
  if (known.lenient || !known.presets) return { preset: named };
  const found = known.presets.find((p) => p.id === named) ?? known.presets.find((p) => p.name.trim().toLowerCase() === named.toLowerCase());
  if (!found) return fail(at, known.presets.length > 0 ? `there is no preset "${named}". The presets are: ${known.presets.map((p) => p.name).join(', ')}. Leave "preset" out to run on the agent's own runner (or the role's).` : `there is no preset "${named}": there are no presets yet. Leave "preset" out to run on the agent's own runner (or the role's).`);
  return { preset: found.id };
}

/**
 * The inputs a definition names, read for the move to the factory: every workflow is started from a session, so that one
 * (and Slack, never built) is dropped. A stored definition's are read leniently (one that cannot be read is left behind);
 * a definition being saved may name only a session (`INPUTS_MOVED`).
 */
function readInputs(value: unknown, lenient: boolean): WorkflowInput[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return lenient ? [] : fail('inputs', INPUTS_MOVED);
  if (lenient) {
    return value.flatMap((raw) => {
      if (!obj(raw) || raw.kind === 'session' || raw.kind === 'slack' || !(WORKFLOW_INPUT_KINDS as readonly unknown[]).includes(raw.kind) || holdsKey(JSON.stringify(raw))) return [];
      try {
        return [{ ...readInput(raw as WorkflowInput, 'inputs') } as WorkflowInput];
      } catch {
        return [];
      }
    });
  }
  value.forEach((raw, i) => {
    if (!obj(raw) || (raw.kind !== 'session' && raw.kind !== 'slack')) fail(`inputs[${i}]`, INPUTS_MOVED);
  });
  return [];
}

/** Which stages can be reached from the start. */
function reachable(start: string, stages: Record<string, WorkflowStage>): Set<string> {
  const seen = new Set<string>([start]);
  const queue = [start];
  while (queue.length > 0) {
    for (const t of stages[queue.shift()!]!.to) if (t.stage !== END && !seen.has(t.stage)) (seen.add(t.stage), queue.push(t.stage));
  }
  return seen;
}

/** Which stages have a way to the end. */
function reachesEnd(stages: Record<string, WorkflowStage>): Set<string> {
  const ends = new Set<string>();
  let grew = true;
  while (grew) {
    grew = false;
    for (const [id, stage] of Object.entries(stages)) {
      if (!ends.has(id) && stage.to.some((t) => t.stage === END || ends.has(t.stage))) (ends.add(id), (grew = true));
    }
  }
  return ends;
}

function checkGraph(start: string, stages: Record<string, WorkflowStage>): void {
  for (const [id, stage] of Object.entries(stages)) {
    stage.to.forEach((t, i) => {
      if (t.stage !== END && !(t.stage in stages)) fail(`stages.${id}.to[${i}].stage`, `there is no stage "${t.stage}". Name one of ${Object.keys(stages).join(', ')}, or "end".`);
    });
    if (stage.same !== null) {
      const other = stages[stage.same];
      if (!other) return fail(`stages.${id}.same`, `there is no stage "${stage.same}".`);
      if (stage.same === id) fail(`stages.${id}.same`, 'a stage cannot carry on in its own session.');
      if (!isSessionStage(other)) fail(`stages.${id}.same`, `"${stage.same}" is not a role or agent stage, so it has no session to carry on in.`);
      if (other.same !== null) fail(`stages.${id}.same`, `"${stage.same}" itself carries on in "${other.same}": name "${other.same}".`);
    }
    if (stage.partOf !== undefined) {
      if (!(stage.partOf in stages)) fail(`stages.${id}.partOf`, `there is no stage "${stage.partOf}".`);
      if (stage.partOf === id) fail(`stages.${id}.partOf`, 'a stage cannot be part of itself.');
    }
  }
  const from = reachable(start, stages);
  const unreached = Object.keys(stages).filter((id) => !from.has(id));
  if (unreached.length > 0) fail(`stages.${unreached[0]}`, `no stage leads here from the start ("${start}").`);
  const ends = reachesEnd(stages);
  const stuck = Object.keys(stages).filter((id) => !ends.has(id));
  if (stuck.length > 0) fail(`stages.${stuck[0]}.to`, 'there is no way from this stage to the end.');
}

/** The workflows a definition's stages start, by id. */
export const startsOf = (stages: Record<string, Pick<WorkflowStage, 'does'>>): string[] => [...new Set(Object.values(stages).flatMap((s) => ('workflow' in s.does ? [s.does.workflow] : [])))];

/**
 * A run that would come back to this workflow through the ones its stages start, as far as the factory's definitions
 * show: refused naming the way round. Only a version of a saved workflow can be come back to (a new one has no id yet).
 */
function checkChain(stages: Record<string, WorkflowStage>, known: WorkflowKnown): void {
  if (!known.self || !known.workflows) return;
  const byId = new Map(known.workflows.map((w) => [w.id, w]));
  for (const [id, stage] of Object.entries(stages)) {
    if (!('workflow' in stage.does)) continue;
    const way = wayBack(stage.does.workflow, known.self, byId);
    if (way) fail(`stages.${id}.does.workflow`, `this would start a run that comes back to this workflow: ${[...way.map((w) => byId.get(w)?.name ?? w), 'this workflow'].join(' → ')}. Loop back to one of its own stages instead.`);
  }
}

/** The workflows from `from` to one that starts `self`, or null when none does. */
function wayBack(from: string, self: string, byId: ReadonlyMap<string, KnownWorkflow>): string[] | null {
  const queue: string[][] = [[from]];
  const seen = new Set<string>([from]);
  while (queue.length > 0) {
    const way = queue.shift()!;
    const here = byId.get(way.at(-1)!);
    if (!here) continue;
    if (here.starts.includes(self)) return way;
    for (const next of here.starts) if (!seen.has(next)) (seen.add(next), queue.push([...way, next]));
  }
  return null;
}

function read(raw: unknown, known: WorkflowKnown): { workflow: Workflow; legacyInputs: WorkflowInput[] } {
  let value = raw;
  if (typeof raw === 'string') {
    if (raw.length > WORKFLOW_TEXT_MAX) fail('the definition', `at most ${WORKFLOW_TEXT_MAX} characters.`);
    try {
      value = JSON.parse(raw);
    } catch (error) {
      fail('the definition', `it is not JSON that can be read (${error instanceof Error ? error.message : String(error)}).`);
    }
  }
  if (known.proposed) value = withRoomForMessages(value);
  if (!obj(value)) return fail('the definition', 'write it as one object: { name, project, on, start, stages, limits }.');
  const name = boundedText(value.name, 'name', WORKFLOW_NAME_MAX, true);
  const later = laterKeyProblem(value, LATER_WORKFLOW_KEYS, '');
  if (later) throw new Problem(later.problem, later.path);
  const project = boundedText(value.project ?? 'all', 'project', 300, true);
  if (value.on !== undefined && !Array.isArray(value.on)) fail('on', 'list the computers that may run it, in order.');
  if (value.quiet !== undefined && typeof value.quiet !== 'boolean') fail('quiet', 'use true or false.');
  if (value.archiveOnSuccess !== undefined && typeof value.archiveOnSuccess !== 'boolean') fail('archiveOnSuccess', 'use true or false.');
  const keepProblem = value.keepFailedRunDays === undefined ? null : failedRunKeepProblem(value.keepFailedRunDays);
  if (keepProblem) fail('keepFailedRunDays', `${keepProblem} Leave it out to follow Settings → Git.`);
  const on = ((value.on as unknown[] | undefined) ?? []).map((c, i) => readComputer(c, `on[${i}]`, known));
  if (on.length > FACTORY_COMPUTERS_MAX) fail('on', `at most ${FACTORY_COMPUTERS_MAX} computers.`);
  if (new Set(on).size !== on.length) fail('on', 'a computer is named twice.');
  const legacyInputs = readInputs(value.inputs, known.lenient === true);
  if (!obj(value.stages) || Object.keys(value.stages).length === 0) return fail('stages', 'a workflow needs at least one stage.');
  const ids = Object.keys(value.stages);
  if (ids.length > WORKFLOW_STAGES_MAX) fail('stages', `at most ${WORKFLOW_STAGES_MAX} stages (it has ${ids.length}).`);
  for (const id of ids) if (!STAGE_ID.test(id) || id === END) fail(`stages.${id}`, `a stage's id is a letter then up to 39 letters, digits, - or _, and not "${END}".`);
  const stages = Object.fromEntries(ids.map((id) => [id, readStage(id, (value.stages as Record<string, unknown>)[id], known)]));
  const written = readStart(value);
  if (!written.ok) throw new Problem(written.problem, written.path);
  const start = boundedText(written.start ?? ids[0], 'start', 40, true);
  if (!(start in stages)) fail('start', `there is no stage "${start}".`);
  checkGraph(start, stages);
  checkChain(stages, known);
  const cards = readCards(value.cards, stages, known);
  const options = value.options === undefined || value.options === null ? undefined : formRead(value.options, 'options');
  const names = afterNamesProblem(stages);
  if (names) throw new Problem(names.problem, names.path);
  readConditions(value.stages as Record<string, unknown>, stages, options ?? [], start, known.lenient === true);
  readStepTexts(stages, options ?? [], known.lenient === true);
  // Read-only is the mode of the session an input starts the run with; the stages after it are its children, in Auto.
  for (const [id, stage] of Object.entries(stages)) if (stage.readOnly && id !== start) fail(`stages.${id}.readOnly`, 'only the first stage runs read-only: the stages after it are sessions under it, in Auto.');
  const limits = obj(value.limits) ? value.limits : {};
  if (value.limits !== undefined && !obj(value.limits)) fail('limits', 'write { "stages", "minutes" }.');
  const workflow: Workflow = {
    name,
    project,
    on,
    start,
    ...(value.quiet === true ? { quiet: true } : {}),
    ...(value.archiveOnSuccess === true ? { archiveOnSuccess: true } : {}),
    ...(value.keepFailedRunDays !== undefined ? { keepFailedRunDays: value.keepFailedRunDays as FailedRunKeepTime } : {}),
    ...(options ? { options } : {}),
    ...(cards ? { cards } : {}),
    stages: ordered(start, stages),
    limits: {
      stages: wholeIn(limits.stages, 'limits.stages', 1, LIMIT_STAGES_MAX, DEFAULT_LIMIT_STAGES),
      minutes: wholeIn(limits.minutes, 'limits.minutes', 1, LIMIT_MINUTES_MAX, DEFAULT_LIMIT_MINUTES),
    },
  };
  return { workflow, legacyInputs };
}

/** A computer in `on`, kept by its id: as written where the account's computers are not known (a stored definition read back). */
function readComputer(value: unknown, where: string, known: WorkflowKnown): string {
  if (!known.computers) return boundedText(value, where, known.lenient ? COMPUTER_LABEL_MAX : COMPUTER_REF_MAX, true);
  const found = computerIdOf(boundedText(value, where, COMPUTER_LABEL_MAX, true), known.computers, known.keptComputers);
  if ('problem' in found) return fail(where, found.problem);
  return found.id.length > COMPUTER_REF_MAX ? fail(where, `at most ${COMPUTER_REF_MAX} characters.`) : found.id;
}

function formRead(value: unknown, where: string): Field[] {
  const read = parseForm(value, where);
  if (!read.ok) throw new Problem(read.problem, where);
  return read.fields;
}

/**
 * Every field a condition may name, by reference: an option by its id, a gate's field as `stage.field`, and what a
 * session stage came to as `stage.outcome`, `stage.sentBack` and `stage.failures`, and what a stage hands over as
 * `stage.output`.
 */
export function fieldScopeOf(def: Pick<Workflow, 'options' | 'stages'>): Map<string, Field> {
  const scope = new Map<string, Field>();
  for (const f of def.options ?? []) scope.set(f.id, f);
  for (const [id, stage] of Object.entries(def.stages)) {
    for (const f of stage.form ?? []) scope.set(`${id}.${f.id}`, { ...f, label: `${stage.name}: ${f.label}` });
    if (isSessionStage(stage)) for (const f of STAGE_OUTCOME_FIELDS) scope.set(`${id}.${f.id}`, { ...f, label: `${stage.name}: ${f.label}` });
    for (const f of stage.outputs ?? []) scope.set(`${id}.${f.id}`, { ...f, label: `${stage.name}: ${f.label}` });
    for (const f of [...stepFields(stage.does), ...afterFields(stage)]) scope.set(`${id}.${f.id}`, { ...f, label: `${stage.name}: ${f.label}` });
  }
  return scope;
}

/** The references a stage itself answers (its form, its outcome, or what it hands over): a condition of its own on them is no condition. */
const ownRefs = (id: string, stage: WorkflowStage): string[] => [...(stage.form ?? []).map((f) => `${id}.${f.id}`), ...(isSessionStage(stage) ? STAGE_OUTCOME_FIELDS.map((f) => `${id}.${f.id}`) : []), ...stepFields(stage.does).map((f) => `${id}.${f.id}`), ...outputRefs(id, stage), ...readRefs(id, stage)];
/** The references to what a stage's steps read, once its way is picked. */
const readRefs = (id: string, stage: Pick<WorkflowStage, 'after'>): string[] => afterFields(stage).map((f) => `${id}.${f.id}`);

/** The references a condition as written names, however deep, before it is known to be one. */
const conditionRefs = (raw: unknown): string[] => (Array.isArray(raw) ? raw.flatMap(conditionRefs) : obj(raw) ? [...(typeof raw.field === 'string' ? [raw.field] : []), ...['all', 'any', 'not'].flatMap((k) => conditionRefs(raw[k]))] : []);

/** The stages' `only` and their ways' `if`, read against the fields, then every combination of answers checked. */
function readConditions(raw: Record<string, unknown>, stages: Record<string, WorkflowStage>, options: readonly Field[], start: string, lenient: boolean): void {
  const scope = fieldScopeOf({ options: [...options], stages });
  for (const [id, stage] of Object.entries(stages)) {
    const rawStage = raw[id] as Record<string, unknown>;
    const own = ownRefs(id, stage);
    if (rawStage.only !== undefined && rawStage.only !== null) {
      const read = parseCondition(rawStage.only, `stages.${id}.only`, scope);
      if (!read.ok) throw new Problem(read.problem, `stages.${id}.only`);
      const self = refsOf(read.condition).find((r) => own.includes(r));
      if (self) fail(`stages.${id}.only`, `"${self}" is this stage's own answer, which is given only once it is entered.`);
      stage.only = read.condition;
    }
    const rawTo = rawStage.to as unknown[];
    stage.to.forEach((t, i) => {
      const value = (rawTo[i] as Record<string, unknown>).if;
      if (value === undefined || value === null) return;
      const read = parseCondition(value, `stages.${id}.to[${i}].if`, scope);
      if (!read.ok) throw new Problem(read.problem, `stages.${id}.to[${i}].if`);
      const mine = refsOf(read.condition).filter((r) => own.includes(r));
      const late = mine.find((r) => readRefs(id, stage).includes(r));
      if (late) fail(`stages.${id}.to[${i}].if`, `"${late}" is read by a step after this stage, when its way is already picked. Test it in a later stage, or read it in a stage of its own.`);
      if (t.on === 'fail' && mine[0]) fail(`stages.${id}.to[${i}].if`, `"${mine[0]}" is this stage's own, and a stage that failed handed nothing over: test an option or an earlier stage.`);
      const self = isSessionStage(stage) ? mine.find((r) => !outputRefs(id, stage).includes(r)) : undefined;
      if (self) fail(`stages.${id}.to[${i}].if`, `"${self}" is what this stage comes to, which is known only once it has chosen its way.`);
      // A card gate's decisions are fixed when its card is raised, before its own form is answered: a way that opened or
      // closed on that form would be missing from the card the person reviews, or offered and then refused.
      const onCard = isCardGate(stage) ? refsOf(read.condition).find((r) => own.includes(r)) : undefined;
      if (onCard) fail(`stages.${id}.to[${i}].if`, `"${onCard}" is answered on this card, and a card gate's decisions are fixed when it is raised: a way cannot depend on it.`);
      t.if = read.condition;
    });
    stage.after?.forEach((step, i) => {
      const value = ((rawStage.after as unknown[])[i] as Record<string, unknown>).if;
      if (value === undefined || value === null) return;
      const at = `stages.${id}.after[${i}].if`;
      const here = thisScope(id, stage, i, scope);
      const wrong = conditionRefs(value).flatMap((ref) => thisRefProblem(ref, id, stage, i, here) ?? [])[0];
      if (wrong) fail(at, wrong);
      const read = parseCondition(value, at, here);
      if (!read.ok) throw new Problem(read.problem, at);
      step.if = read.condition;
    });
    if (isCardGate(stage) && picksOwnWay(stage)) fail(`stages.${id}.form`, 'a card gate is decided by its decisions, so its ways take no condition that picks one.');
    // An approval can close (the card expired, or was too large to review whole), so a card gate must always keep a way on
    // that does not approve: at least one revise or decline way with no condition, open whatever was answered before.
    if (isCardGate(stage) && !stage.to.some((t) => t.decision && t.decision.role !== 'approve' && t.if === undefined)) fail(`stages.${id}.to`, 'a card gate keeps at least one way that does not approve (revise or decline) with no "if", so the card can always be sent back or declined when it cannot be approved.');
  }
  for (const [id, stage] of Object.entries(stages)) {
    const problem = waysProblem(id, stage, lenient);
    if (problem) throw new Problem(problem.problem, problem.path);
  }
  const checked: Record<string, CheckedStage> = Object.fromEntries(Object.entries(stages).map(([id, s]) => {
    const kind = stageKind(s.does);
    return [id, { kind: kind === 'role' || kind === 'agent' ? 'session' : kind === 'workflow' || kind === 'request' ? 'action' : kind, ...(s.only ? { only: s.only } : {}), to: s.to, picksOwnWay: picksOwnWay(s), ...(s.outputs ? { outputs: outputRefs(id, s) } : {}), renews: ownRefs(id, s).filter((ref) => !outputRefs(id, s).includes(ref) && !readRefs(id, s).includes(ref)), ...(readRefs(id, s).length ? { reads: { all: readRefs(id, s), passed: readsAfter(s, true).map((name) => `${id}.${name}`), failed: readsAfter(s, false).map((name) => `${id}.${name}`) } } : {}), ...(s.after?.some((step) => step.required) ? { mayFailAfter: true } : {}), ...(s.endSuccessfullyOn?.length ? { mayEnd: true } : {}), ...(routedByOutputs(id, s) ? { picks: 'first' as const } : kind === 'command' || isCarriedOut(kind) ? { picks: 'marked' as const } : {}) }];
  }));
  // What a stage hands over is never taken as there: the stage may have failed, been skipped or not run yet.
  const handed = allOutputRefs(stages);
  const always = new Set([...scope.entries()].filter(([ref, f]) => !handed.has(ref) && (f.required || f.default !== undefined)).map(([ref]) => ref));
  const problem = strandedDetail(start, checked, scope, always, lenient);
  if (problem) throw new Problem(problem.message, problem.path);
}

/**
 * Every reference a pre-made step's texts and a command's variables use names something the run will have, and none stands
 * in a command's own text (a definition read back keeps one it was saved with: it was never filled in).
 */
function readStepTexts(stages: Record<string, WorkflowStage>, options: readonly Field[], lenient: boolean): void {
  const scope = fieldScopeOf({ options: [...options], stages });
  const ids = new Set(Object.keys(stages));
  const savers = new Set(Object.entries(stages).filter(([, s]) => isSessionStage(s) || stageKind(s.does) === 'command').map(([id]) => id));
  for (const [id, stage] of Object.entries(stages)) {
    for (const { where, text } of stepTexts(stage.does, stage.prompt, `stages.${id}`)) {
      const problem = textRefsProblem(text, ids, scope, savers);
      if (problem) fail(where, problem);
    }
    for (const [name, text] of Object.entries(stage.env ?? {})) {
      const problem = envRefsProblem(id, text, ids, scope);
      if (problem) fail(`stages.${id}.env.${name}`, problem);
    }
    stage.after?.forEach((step, i) => {
      const here = thisScope(id, stage, i, scope);
      for (const { where, text } of afterTexts(step, `stages.${id}.after[${i}]`)) {
        const problem = afterTextProblem(text, id, stage, i, here, ids, savers);
        if (problem) fail(where, problem);
      }
    });
    const order = stage.after ? afterOrderProblem(id, stage.after) : null;
    if (order) fail(`stages.${id}.after[${order.index}]`, order.problem);
    const spliced = !lenient && 'command' in stage.does ? commandRefProblem(stage.does.command, ids, scope) : null;
    if (spliced) fail(`stages.${id}.does.command`, spliced);
  }
}

/** A gate that shows a decision card. */
const isCardGate = (stage: Pick<WorkflowStage, 'does' | 'card'>): boolean => stageKind(stage.does) === 'gate' && stage.card?.from !== undefined;

/** A gate with a form whose every way has an `if`: it picks its own way from the answers, and exactly one holds. */
export const picksOwnWay = (stage: Pick<WorkflowStage, 'does' | 'form' | 'to'>): boolean => stageKind(stage.does) === 'gate' && !!stage.form && stage.to.every((t) => t.if !== undefined);

/** The stages in one order: the start, then as they are reached, each stage's ways out in their order. */
function ordered(start: string, stages: Record<string, WorkflowStage>): Record<string, WorkflowStage> {
  const order: string[] = [start];
  for (let i = 0; i < order.length; i++) for (const t of stages[order[i]!]!.to) if (t.stage !== END && !order.includes(t.stage)) order.push(t.stage);
  return Object.fromEntries(order.map((id) => [id, stages[id]!]));
}

/** A definition read and checked: the workflow in its canonical shape, or the problem, with the place it is about. */
export function parseWorkflow(raw: unknown, known: WorkflowKnown): ParsedWorkflow {
  try {
    return { ok: true, ...read(raw, known) };
  } catch (error) {
    if (error instanceof Problem) return { ok: false, problem: error.message, path: error.path };
    throw error;
  }
}

/**
 * A definition read back from where it is kept (`STORED`): read once per text and shared by every run and every pass that
 * holds the same one, so frozen.
 */
export const parseStoredWorkflow: (text: string) => ParsedWorkflow = memoByText((text) => deepFrozen(parseWorkflow(text, STORED)), { chars: 16_000_000 });

/** What is wrong with a definition, or null. */
export function workflowProblem(raw: unknown, known: WorkflowKnown): string | null {
  const parsed = parseWorkflow(raw, known);
  return parsed.ok ? null : parsed.problem;
}

// ---- the canonical text ----------------------------------------------------------------------------------------------

/** A card gate's `does` as stored: `{ "gate": "card" }`, which a parser from before Factory Cards refuses (fail closed). */
const doesOut = (s: WorkflowStage): unknown => ('gate' in s.does && s.card?.from !== undefined ? { gate: 'card' } : s.does);

const stageOut = (s: WorkflowStage): Record<string, unknown> => ({
  name: s.name,
  does: doesOut(s),
  ...(s.prompt ? { prompt: s.prompt } : {}),
  same: s.same,
  retries: s.retries,
  timeoutMinutes: s.timeoutMinutes,
  to: s.to.map((t) => ({ stage: t.stage, when: t.when, ...(t.on ? { on: t.on } : {}), ...(t.as ? { as: t.as } : {}), ...(t.if ? { if: conditionJson(t.if) } : {}), ...(t.decision ? { decision: t.decision } : {}) })),
  ...(s.readOnly ? { readOnly: true } : {}),
  ...(s.preset ? { preset: s.preset } : {}),
  ...(s.partOf ? { partOf: s.partOf } : {}),
  ...(s.only ? { only: conditionJson(s.only) } : {}),
  ...(s.form ? { form: s.form } : {}),
  ...(s.card ? { card: s.card } : {}),
  ...(s.requires ? { requires: s.requires } : {}),
  ...(s.secrets ? { secrets: s.secrets } : {}),
  ...(s.artifacts ? { artifacts: s.artifacts } : {}),
  ...(s.env ? { env: s.env } : {}),
  ...(s.outputs ? { outputs: s.outputs } : {}),
  ...(s.endSuccessfullyOn ? { endSuccessfullyOn: s.endSuccessfullyOn } : {}),
  ...(s.after ? { after: s.after.map(stepOut) } : {}),
});

/** The canonical text of a workflow: one key order, the stages in `ordered`'s order, two-space indent. */
export function workflowText(f: Workflow): string {
  const known = storedTexts.get(f);
  if (known !== undefined) return known;
  const text = writtenText(f);
  // A frozen one never changes, so neither does its text.
  if (Object.isFrozen(f)) storedTexts.set(f, text);
  return text;
}

const storedTexts = new WeakMap<Workflow, string>();

function writtenText(f: Workflow): string {
  return JSON.stringify(
    {
      name: f.name,
      project: f.project,
      on: f.on,
      start: startOut(f),
      ...(f.quiet ? { quiet: true } : {}),
      ...(f.archiveOnSuccess ? { archiveOnSuccess: true } : {}),
      ...(f.keepFailedRunDays !== undefined ? { keepFailedRunDays: f.keepFailedRunDays } : {}),
      ...(f.options ? { options: f.options } : {}),
      ...(f.cards ? { cards: f.cards } : {}),
      stages: Object.fromEntries(Object.entries(f.stages).map(([id, s]) => [id, stageOut(s)])),
      limits: { stages: f.limits.stages, minutes: f.limits.minutes },
    },
    null,
    2,
  );
}

/** The workflow as people and agents read and edit it: its computers by name, which a save reads back to the same ids. */
export const shownWorkflow = (f: Workflow, account: AccountComputers): Workflow => ({ ...f, on: f.on.map((ref) => computerLabel(ref, account)) });
export const shownWorkflowText = (f: Workflow, account: AccountComputers): string => workflowText(shownWorkflow(f, account));

/** Every piece of text in a workflow, for the key-shape rule where a stored one is read back. */
export const workflowHoldsKey = (f: Workflow): boolean => holdsKey(workflowText(f));

/**
 * A gate's choices as the user is offered them, on its card and on the workflow's page alike: each worded by its `when`
 * (else the stage it goes to, or Finish), the first the primary one.
 */
export interface GateChoice {
  stage: string;
  label: string;
  primary: boolean;
}
export const gateChoices = (to: readonly Pick<StageTo, 'stage' | 'when'>[]): GateChoice[] =>
  to.map((t, i) => ({ stage: t.stage, label: t.when || (t.stage === END ? 'Finish' : t.stage), primary: i === 0 }));
