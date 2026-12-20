// Runs across the account's computers (Factories design, section 6): each computer sends only the runs it runs,
// as fields `xr|<id>` of its record `workflows|<its id>` in the `workflows` list (the names from before the rename, which every computer reads), and reads every other computer's, as
// the agents' parts travel (shared/agent-parts.ts). Written only by the computer that runs it, read everywhere; never
// one of a project kept off Kestrel Connect. Pure and browser-safe.
import { keepFields, type Fields, type FieldValue } from '@kestrel/agent-contract/shared/arrangement';
import { arrivalHoldsKey } from '@kestrel/agent-contract/shared/workflow-input';
import { holdsKey } from '@kestrel/agent-contract/shared/project-material-record';
import { asRun, runJson, type Run } from '@kestrel/agent-contract/shared/workflow-run';

export const RUNS_LIST = 'workflows';
export const runsLabel = (machine: string): string => `workflows|${machine}`;
/** Who ran a run before this computer had an account. */
export const LOCAL_RUN_MACHINE = 'local';
/** Runs a computer sends: the newest, running or not. */
export const RUNS_SENT = 200;

const KEY = 'xr|';
export const runKey = (id: string): string => `${KEY}${id}`;

/** A run travels as its JSON text: a stage's report nests deeper than a field value may (shared/arrangement.ts). */
export const runsAsFields = (list: readonly Run[]): Fields => Object.fromEntries(list.map((w) => [runKey(w.id), [w.updatedAt, JSON.stringify(runJson(w)) as FieldValue] as const]));

const parsed = (value: unknown): unknown => {
  if (typeof value !== 'string') return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};

export function runOfField(key: string, value: unknown): Run | null {
  if (!key.startsWith(KEY)) return null;
  const w = asRun(parsed(value));
  return w && runKey(w.id) === key ? w : null;
}

export const runsOfFields = (fields: Fields): Run[] => Object.entries(fields).flatMap(([key, [, value]]) => runOfField(key, value) ?? []);

export const runIsMine = (w: Pick<Run, 'machine'>, me: string): boolean => w.machine === me || w.machine === LOCAL_RUN_MACHINE;

export interface RunPrivacy {
  me: string;
  /** Project ids kept off Kestrel Connect (`none` for a run with no project). */
  keptOff: readonly string[];
}

/** What leaves this computer: its own runs, named by its id, less those of a project kept off; the newest RUNS_SENT. */
export function travellingRuns(fields: Fields, privacy: RunPrivacy): Fields {
  return runsAsFields(runsToShare(runsOfFields(fields), privacy).map(w => ({ ...w, machine: privacy.me })));
}

/** Use the same visibility and history limit for a run and its acknowledgement. */
export function runsToShare(runs: readonly Run[], privacy: RunPrivacy): Run[] {
  // What came in from outside with a key shape in it stays here with its run (Factories design, section 7).
  // So does one whose actions keep text with a key shape (a pull request's form as the agent wrote it).
  const mine = runs.filter((w) => runIsMine(w, privacy.me) && !privacy.keptOff.includes(w.project ?? 'none') && !(w.input.kind !== 'session' && arrivalHoldsKey(w.input)) && !holdsKey(JSON.stringify(w.data)) && !holdsKey(JSON.stringify(w.notes ?? [])));
  return mine.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, RUNS_SENT);
}

/** What arrives: readable runs as they are. */
export const arrivingRuns = (fields: Fields): Fields => runsAsFields(runsOfFields(fields));

/** What this computer keeps: the readable ones. */
export function keptRuns(fields: Fields): Fields {
  const keys = new Set(runsOfFields(fields).map((w) => runKey(w.id)));
  return keepFields(fields, (key) => keys.has(key));
}
