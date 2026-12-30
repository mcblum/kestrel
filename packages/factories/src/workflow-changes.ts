// What changed between two versions of a workflow, in one short line (the Definition & versions tab's list; Factories
// design, section 15). The whole difference is the diff of their canonical texts; this names the first things that
// changed, in the definition's order. Pure and browser-safe.
import { END, stepName, workflowText, type Workflow, type WorkflowStage } from '@kestrel/agent-contract/workflows';

/** How many changes the line names before "and N more". */
const NAMED = 2;

const wayName = (f: Workflow, stage: string): string => (stage === END ? 'Finish' : (f.stages[stage]?.name ?? stage));
const wayKey = (t: WorkflowStage['to'][number]): string => `${t.stage}|${t.on ?? ''}`;

/** The steps after a stage that came, went or changed. A step still there word for word is the same one, wherever it stands now. */
function stepChanges(a: WorkflowStage, b: WorkflowStage): string[] {
  const was = (a.after ?? []).map((step) => ({ name: stepName(step), text: JSON.stringify(step) }));
  const is = (b.after ?? []).map((step) => ({ name: stepName(step), text: JSON.stringify(step) }));
  const gone = [...was];
  const come = is.filter((step) => {
    const at = gone.findIndex((old) => old.text === step.text);
    if (at >= 0) gone.splice(at, 1);
    return at < 0;
  });
  const out: string[] = [];
  for (const step of come) {
    const at = gone.findIndex((old) => old.name === step.name);
    if (at >= 0) gone.splice(at, 1);
    out.push(`${at >= 0 ? 'Changes' : 'Adds'} the step ${step.name} after ${b.name}`);
  }
  for (const step of gone) out.push(`Removes the step ${step.name} after ${b.name}`);
  return out.length === 0 && was.some((step, i) => step.text !== is[i]?.text) ? [`Reorders the steps after ${b.name}`] : out;
}

function stageChanges(a: WorkflowStage, b: WorkflowStage, before: Workflow, after: Workflow): string[] {
  const out: string[] = [];
  const aWays = new Map(a.to.map((t) => [wayKey(t), t]));
  const bWays = new Map(b.to.map((t) => [wayKey(t), t]));
  for (const [key, t] of bWays) if (!aWays.has(key)) out.push(`Adds ${b.name} → ${wayName(after, t.stage)}`);
  for (const [key, t] of aWays) if (!bWays.has(key)) out.push(`Removes ${a.name} → ${wayName(before, t.stage)}`);
  for (const [key, t] of bWays) {
    const old = aWays.get(key);
    if (old && old.when !== t.when) out.push(`Rewords ${b.name} → ${wayName(after, t.stage)}`);
    if (old && JSON.stringify(old.if) !== JSON.stringify(t.if)) out.push(`Changes when ${b.name} → ${wayName(after, t.stage)} is taken`);
  }
  if (a.name !== b.name) out.push(`Renames ${a.name} to ${b.name}`);
  if (JSON.stringify(a.does) !== JSON.stringify(b.does)) out.push(`Changes who does ${b.name}`);
  if (a.prompt !== b.prompt) out.push(`Changes ${b.name}'s instructions`);
  if (JSON.stringify(a.outputs) !== JSON.stringify(b.outputs)) out.push(`Changes what ${b.name} hands over`);
  if (JSON.stringify(a.env) !== JSON.stringify(b.env)) out.push(`Changes the environment of ${b.name}`);
  out.push(...stepChanges(a, b));
  if (a.retries !== b.retries) out.push(`${b.name} retries ${a.retries} → ${b.retries}`);
  if (a.timeoutMinutes !== b.timeoutMinutes) out.push(`${b.name} time limit ${a.timeoutMinutes} → ${b.timeoutMinutes} min`);
  if (a.same !== b.same) out.push(`Changes the session ${b.name} works in`);
  return out;
}

/** The line for `after`, compared with the version before it; "First version" when there is none. */
export function versionChange(before: Workflow | null, after: Workflow): string {
  if (!before) return 'First version';
  const changes: string[] = [];
  for (const [id, s] of Object.entries(after.stages)) {
    const old = before.stages[id];
    if (!old) changes.push(`Adds ${s.name}`);
    else changes.push(...stageChanges(old, s, before, after));
  }
  for (const [id, s] of Object.entries(before.stages)) if (!(id in after.stages)) changes.push(`Removes ${s.name}`);
  if (before.name !== after.name) changes.push(`Renames it ${after.name}`);
  if (before.start !== after.start) changes.push(`Starts at ${wayName(after, after.start)}`);
  if (JSON.stringify(before.on) !== JSON.stringify(after.on)) changes.push('Changes where it runs');
  if (before.project !== after.project) changes.push('Changes its project');
  if (before.limits.stages !== after.limits.stages || before.limits.minutes !== after.limits.minutes) changes.push('Changes its limits');
  if (before.keepFailedRunDays !== after.keepFailedRunDays) changes.push('Changes how long a failed run keeps its worktree');
  if (changes.length === 0) return workflowText(before) === workflowText(after) ? 'No change' : 'Changes the definition';
  const named = changes.slice(0, NAMED).join(' · ');
  return changes.length > NAMED ? `${named} · and ${changes.length - NAMED} more` : named;
}
