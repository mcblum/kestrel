// The format a stored definition is written in (workflow-stage-actions design, sections 8.11 and 8.12). A definition
// that uses none of format 2's keys is format 1 and its text is byte for byte what it always was. One that uses any is
// format 2, stored with `"start": { "stage": "<id>", "format": 2 }`: a Kestrel from before format 2 ignores keys it does
// not know, so it would run such a workflow without them, but it reads `start` as text and refuses the whole definition.
// From format 2 on a parser refuses a format it does not know. Format 3 is a definition with `after` steps, which a
// Kestrel that reads up to format 2 would run without them. Each definition is written in the lowest format that holds
// it, so one that uses nothing newer stays what it was. Pure and browser-safe.
import type { Workflow, WorkflowStage } from './workflow.ts';

/** The newest format this Kestrel reads and writes. */
export const WORKFLOW_FORMAT = 3;

const obj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Whether a stage uses a key only format 2 has: what it hands over, `env`, or a failure way with a condition. */
export const stageNeedsFormat2 = (s: Pick<WorkflowStage, 'to' | 'outputs' | 'env'>): boolean => !!s.outputs || !!s.env || s.to.some((t) => t.on === 'fail' && t.if !== undefined);

/** The format a definition is written in: the lowest that holds it. */
export const formatOf = (stages: Readonly<Record<string, Pick<WorkflowStage, 'to' | 'outputs' | 'env' | 'after'>>>): 1 | 2 | 3 =>
  Object.values(stages).some((s) => s.after) ? 3 : Object.values(stages).some(stageNeedsFormat2) ? 2 : 1;

/** A definition's `start` as it is stored. */
export const startOut = (f: Pick<Workflow, 'start' | 'stages'>): unknown => (formatOf(f.stages) === 1 ? f.start : { stage: f.start, format: formatOf(f.stages) });

export type StartRead = { ok: true; start: unknown } | { ok: false; problem: string; path: string };

/** The start stage as written, in either form, or why this Kestrel does not read the definition. */
export function readStart(value: Record<string, unknown>): StartRead {
  const no = (path: string, what: string): StartRead => ({ ok: false, problem: `${path}: ${what}`, path });
  const known = (format: unknown): boolean => format === undefined || [1, 2, WORKFLOW_FORMAT].includes(format as number);
  const unknown = (path: string, format: unknown) => no(path, typeof format === 'number'
    ? `this workflow is written in format ${format}, and this Kestrel reads up to format ${WORKFLOW_FORMAT}. Update Kestrel on this computer to use it.`
    : `write ${WORKFLOW_FORMAT}, or leave it out.`);
  if (!known(value.format)) return unknown('format', value.format);
  if (!obj(value.start)) return { ok: true, start: value.start };
  if (!known(value.start.format)) return unknown('start.format', value.start.format);
  const extra = Object.keys(value.start).find((k) => k !== 'stage' && k !== 'format');
  if (extra) return no(`start.${extra}`, 'write the start as a stage\'s id, or { "stage", "format" }.');
  return { ok: true, start: value.start.stage };
}

/** An unfinished definition kept as JSON (an editor's draft that does not parse yet), with its start as the stage's id. */
export function draftOf(raw: unknown): Workflow {
  const def = raw as Workflow;
  return obj(raw) && obj(raw.start) ? { ...def, start: typeof raw.start.stage === 'string' ? raw.start.stage : '' } : def;
}

/** The format in the format's words (`WORKFLOW_FORMAT_WORDS`). */
export const FORMAT_WORDS = 'Kestrel writes start as { "stage", "format" } in a definition that uses outputs, env, an if on a failure way (format 2) or after (format 3), so that an older Kestrel refuses it instead of running it without them; write start as the stage\'s id, or leave it as you read it.';
