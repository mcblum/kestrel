// What Context & inputs says of each input (design/factory-context, approved by Matt 2026-12-19): the source line under
// its name (kind, then its details), where it goes (the destination's name, then what kind of destination it is), the
// switch's words, and each workflow as the Edit input page's picker names it (name; project · version · first stage), so
// workflows with similar names can be told apart. One place for these words, read by the list, the search and the page.
import { NO_ACCOUNT_COMPUTERS, noComputerWhy, type AccountComputers } from '@kestrel/agent-contract/computers';
import { scheduleWords } from '@kestrel/agent-contract/workflows';
import type { FactoryInputSummary, FactoryInputsState } from '@kestrel/factories';
import type { InputSwitches, SwitchedInputKind } from '@kestrel/agent-contract/workflows';
import type { WorkflowSummary } from '@kestrel/factories';

/** An input's kind as a row names it. */
export const KIND_NAME: Record<SwitchedInputKind, string> = {
  schedule: 'Schedule', ticket: 'Ticket', 'pull-request': 'Pull request', hook: 'Webhook',
};

/** A pull request input with no project pinned works in the request's own repository. */
export const FROM_PULL_REQUEST = 'From pull request';

type InputStatus = FactoryInputsState['inputs'][number] | undefined;

const TRACKERS: Record<string, string> = { jira: 'Jira', linear: 'Linear' };

/** The line under an input's name: its kind, then what it listens for and, for a collecting input, what it holds. */
export function inputSource(input: FactoryInputSummary, status?: InputStatus, waiting?: number | null): string {
  const spec = input.spec;
  const details: (string | null | false | undefined)[] = spec?.kind === 'schedule' ? [scheduleWords(spec.schedule), spec.schedule.zone]
    : spec?.kind === 'ticket' ? [spec.source ? TRACKERS[spec.source] ?? spec.source : 'Every tracker', spec.label, spec.assigned && 'Assigned to you']
      : spec?.kind === 'pull-request' ? ['Review requested']
        : [];
  const collected = status?.collected;
  const dropped = Object.values(status?.dropped ?? {}).reduce<number>((n, d) => n + (d ?? 0), 0);
  details.push(collected === null ? 'Waiting for store sync' : collected && `${collected.count} collected`);
  if (dropped > 0) details.push(`${dropped} dropped`);
  if (waiting) details.push(`${waiting} waiting`);
  return [KIND_NAME[input.kind], ...details.filter(Boolean)].join(' · ');
}

/** Where an input goes, as its row says it: the destination's name, then what kind of destination that is. */
export function inputDestination(input: Pick<FactoryInputSummary, 'pin' | 'collect' | 'kind'>, workflows: readonly WorkflowSummary[], projectName: (key: string) => string, computers: AccountComputers = NO_ACCOUNT_COMPUTERS): { name: string; kind: string } {
  if (input.collect) return { name: input.collect, kind: 'Store collection' };
  if (!input.pin) return { name: 'Foreman', kind: 'Chooses a workflow' };
  const workflow = workflows.find((w) => w.id === input.pin?.workflow);
  if (!workflow) return { name: 'Missing workflow', kind: 'Workflow · Choose another in Edit' };
  if (noComputerWhy(workflow.def.on, computers)) return { name: workflow.def.name, kind: 'Workflow · Its computers are not in your account' };
  const project = input.pin.project ? projectName(input.pin.project)
    : workflow.def.project !== 'all' ? projectName(workflow.def.project)
      : input.kind === 'pull-request' ? FROM_PULL_REQUEST : 'No project';
  return { name: workflow.def.name, kind: `Workflow · ${project}` };
}

/** The switch's words: Off; or On, with "Off in Settings" when its kind is switched off for every factory. */
export function switchWords(input: Pick<FactoryInputSummary, 'on' | 'kind'>, switches: InputSwitches): { on: boolean; state: string; note: string | null } {
  if (!input.on) return { on: false, state: 'Off', note: null };
  return { on: true, state: 'On', note: switches[input.kind] ? null : 'Off in Settings' };
}

/** A workflow as the picker names it: its name, then project (or Multiple projects) · version · first stage. */
export function workflowChoice(workflow: WorkflowSummary, projectName: (key: string) => string): { name: string; detail: string } {
  const project = workflow.def.project === 'all' ? 'Multiple projects' : projectName(workflow.def.project);
  const first = workflow.def.stages[workflow.def.start];
  return { name: workflow.def.name, detail: `${project} · v${workflow.version} · ${first?.name ?? workflow.def.start}` };
}

/** Whether an input matches what was typed into the selection bar's search: its name, source line or destination. */
export function inputMatches(words: readonly string[], query: string): boolean {
  const q = query.trim().toLowerCase();
  return !q || words.join(' ').toLowerCase().includes(q);
}

/** The split action's own label: Turn off while any checked input is on (or none is checked), else Turn on. */
export const mainSwitchAction = (checked: readonly Pick<FactoryInputSummary, 'on'>[]): 'Turn off' | 'Turn on' =>
  checked.length === 0 || checked.some((i) => i.on) ? 'Turn off' : 'Turn on';
