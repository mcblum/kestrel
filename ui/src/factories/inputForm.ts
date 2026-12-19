// The Edit input page's form (InputPage.tsx) as pure rules, so they are tested without a page: what the input sends to
// its route, and why it cannot be saved yet.
import type { FactoryInputSummary } from '@kestrel/server/factories';
import type { JobSchedule } from '@kestrel/agent-contract/shared/job-schedule';
import type { SwitchedInputKind } from '@kestrel/agent-contract/shared/workflow-input';

export type InputRoute = 'foreman' | 'collect' | 'workflow';

export interface InputForm {
  name: string; kind: SwitchedInputKind; schedule: JobSchedule; text: string; source: string; assigned: boolean; label: string;
  route: InputRoute; workflow: string; project: string; collection: string;
}

/** What the input sends to its route: only the active destination, keeping a pinned workflow's answers while it stays. */
export function routeOf(form: InputForm, input: FactoryInputSummary | undefined) {
  return {
    name: form.name.trim(),
    pin: form.route === 'workflow' ? {
      workflow: form.workflow, project: form.project || null,
      ...(input?.pin?.workflow === form.workflow && input.pin.options ? { options: input.pin.options } : {}),
    } : null,
    collect: form.route === 'collect' ? form.collection.trim() : null,
  };
}

/** Why the form cannot be saved yet, or null. A workflow running in several projects needs one unless a pull request brings its own. */
export function inputProblem(form: InputForm, others: readonly Pick<FactoryInputSummary, 'name'>[], workflows: readonly { id: string; def: { project: string } }[]): string | null {
  const workflow = workflows.find((w) => w.id === form.workflow);
  if (!form.name.trim()) return 'Name the input.';
  if (others.some((i) => i.name.toLowerCase() === form.name.trim().toLowerCase())) return 'This input name is already in use.';
  if (form.route === 'collect' && !form.collection.trim()) return 'Name the collection.';
  if (form.route === 'workflow' && !form.workflow) return 'Choose a workflow.';
  if (form.route === 'workflow' && !workflow) return 'That workflow was deleted. Choose another.';
  if (form.route === 'workflow' && workflow?.def.project === 'all' && form.kind !== 'pull-request' && !form.project) return 'Choose a project for this workflow.';
  return null;
}
