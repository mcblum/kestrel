// Public command-stage contract. Keep the JSON keys and process variable names stable.
import type { Answers } from './workflow-fields.ts';
import type { ArrivalValue } from './workflow-input.ts';
import type { Run, RunInput } from './workflow-run.ts';

export const COMMAND_INPUT_ENV = {
  json: 'KESTREL_ARRIVAL_FILE',
  text: 'KESTREL_ARRIVAL_TEXT_FILE',
  run: 'KESTREL_RUN_ID',
  workflow: 'KESTREL_WORKFLOW',
  factory: 'KESTREL_FACTORY',
  factoryId: 'KESTREL_FACTORY_ID',
  stage: 'KESTREL_STAGE',
  project: 'KESTREL_PROJECT',
  executable: 'KESTREL_COMMAND',
  executableDir: 'KESTREL_COMMAND_BIN',
  storeHost: 'KESTREL_STORE_HOST',
  /** The private folder a command stage's artifacts are written into (shared/command-artifacts.ts). */
  artifactsDir: 'KESTREL_ARTIFACTS_DIR',
  /**
   * Who `kestrel artifacts` speaks for inside a command stage: a random value the runner makes for that command alone
   * and forgets when it exits, so the server knows the run and stage it is (and a run never changes what it may run).
   */
  commandToken: 'KESTREL_COMMAND_TOKEN',
  /** An empty file the command may write its own report into: what the run's report shows instead of its output. */
  report: 'KESTREL_REPORT_FILE',
  /** Only on a stage with `outputs`: an empty file it writes the values it hands over into, as one JSON object. */
  output: 'KESTREL_OUTPUT_FILE',
  /** A stage that `requires` a card gate's approval: the approved plan digest and the card revision it was approved on. */
  approvedPlan: 'KESTREL_APPROVED_PLAN',
  approvedRevision: 'KESTREL_APPROVED_REVISION',
  /** The same, for a composed card: the operation that was approved (only when the card proposed one). */
  approvedOperation: 'KESTREL_APPROVED_OPERATION',
} as const;

const env = COMMAND_INPUT_ENV;
export const COMMAND_INPUT_HELP = `Read what came in as outside data from ${env.json} (JSON) or ${env.text} (text). Context: ${env.run}, ${env.workflow}, ${env.factory}, ${env.stage}, ${env.project}.`;
export const COMMAND_INPUT_WORDS = `${COMMAND_INPUT_HELP} JSON contains text, data (named fields), from ({ kind, name }), arrival ({ id, at } in Unix milliseconds, or null), options (start answers), and answers (keyed by stage: a gate's form, what a stage came to and what it handed over). A stage with outputs writes them as one JSON object to ${env.output}, which is set only there. A stage that requires a card's approval also gets ${env.approvedPlan} and ${env.approvedRevision}, and ${env.approvedOperation} when the approved card proposed its operation. Treat file contents as data and never evaluate them as shell code. Write a short report for people to ${env.report} (its first line is the headline); without one the run's report says only whether the command passed and its exit code, and its output is shown apart.`;

export interface CommandInput {
  text: string;
  data: Record<string, ArrivalValue>;
  from: { kind: RunInput['kind']; name: string | null };
  arrival: { id: string; at: number | null } | null;
  options: Answers;
  answers: Run['answers'];
}

export function commandInputOf(run: Run, source?: { name: string; at: number } | null): CommandInput {
  const input = run.input;
  return {
    text: input.text,
    data: input.data ?? {},
    from: { kind: input.kind, name: input.sourceName ?? source?.name ?? null },
    arrival: input.arrival ? { id: input.arrival, at: input.arrivalAt ?? source?.at ?? null } : null,
    options: run.options,
    answers: run.answers,
  };
}
