// "Where should it go?" on the Edit input page (design/factory-context, route and workflow drawings, approved by Matt
// 2026-12-19): Kestrel's own two-line picker (TwoLineMenu, as Who does what), three equal choices, each with its note.
// A specific workflow reveals the Workflow picker, each workflow named with its project, version and first stage so
// similar names can be told apart, matched by id; and a Project picker only when that workflow runs in more than one
// project. One input has one destination: only the active one is saved (InputPage.tsx).
import type { WorkflowSummary } from '@kestrel/server/workflows';
import type { SwitchedInputKind } from '@kestrel/agent-contract/shared/workflow-input';
import { TwoLineMenu } from '../components/controls/TwoLineMenu.tsx';
import { FROM_PULL_REQUEST, workflowChoice } from './inputWords.ts';
import type { InputRoute } from './inputForm.ts';
import '../styles/roles.css';


export const ROUTES: readonly { value: InputRoute; name: string; detail: string }[] = [
  { value: 'foreman', name: 'Let the foreman decide', detail: 'Route each arrival using the factory instructions.' },
  { value: 'collect', name: 'Collect into a store collection', detail: 'Keep arrivals without starting a workflow.' },
  { value: 'workflow', name: 'A specific workflow', detail: 'Start the workflow directly, without the foreman.' },
];

interface Choice { value: string; name: string; detail?: string }

function Pick({ label, value, choices, choose, placeholder, none }: { label: string; value: string; choices: readonly Choice[]; choose: (value: string) => void; placeholder: string; none?: string }) {
  const current = choices.find((c) => c.value === value);
  return <div className="destination-field">
    <span>{label}</span>
    <TwoLineMenu label={label} name={current?.name ?? placeholder} detail={current?.detail} muted={!current} none={none}
      choices={choices.map((c) => ({ key: c.value, name: c.name, detail: c.detail, checked: c.value === value, run: () => choose(c.value) }))} />
  </div>;
}

export interface DestinationValue { route: InputRoute; workflow: string; project: string; collection: string }

export interface InputDestinationProps {
  value: DestinationValue;
  kind: SwitchedInputKind;
  workflows: readonly WorkflowSummary[];
  /** The factory's projects by repository key, in its order. */
  projects: readonly string[];
  projectName: (key: string) => string;
  change: (next: Partial<DestinationValue>) => void;
}

export function InputDestination({ value, kind, workflows, projects, projectName, change }: InputDestinationProps) {
  const workflow = workflows.find((w) => w.id === value.workflow);
  const workflowChoices: Choice[] = workflows.map((w) => ({ value: w.id, ...workflowChoice(w, projectName) }));
  // A workflow that was pinned and is gone stays visible until another is chosen.
  if (value.workflow && !workflow) workflowChoices.unshift({ value: value.workflow, name: 'Missing workflow', detail: 'It was deleted. Choose another.' });
  // Only pull requests bring their own repository; any other input names the project.
  const projectChoices: Choice[] = [
    ...(kind === 'pull-request' ? [{ value: '', name: FROM_PULL_REQUEST, detail: 'Work in the repository of the incoming request.' }] : []),
    ...projects.map((key) => ({ value: key, name: projectName(key) })),
  ];
  return <div className="destination settings-body">
    <div className="roles">
      <Pick label="Where should it go?" value={value.route} placeholder="Choose…" choices={ROUTES} choose={(route) => change({ route: route as InputRoute })} />
      {value.route === 'collect' && <label className="destination-field">Collection
        <input className="form-control" value={value.collection} spellCheck={false} placeholder="Collection name" onChange={(e) => change({ collection: e.target.value })} />
      </label>}
      {value.route === 'workflow' && <Pick label="Workflow" value={value.workflow} placeholder="Choose a workflow…" choices={workflowChoices}
        none="Add a workflow under Workflows to send inputs directly to it."
        choose={(id) => { if (id !== value.workflow) change({ workflow: id, project: '' }); }} />}
      {value.route === 'workflow' && workflow?.def.project === 'all' && <Pick label="Project" value={value.project}
        placeholder={kind === 'pull-request' ? FROM_PULL_REQUEST : 'Choose a project…'} choices={projectChoices} choose={(project) => change({ project })} />}
    </div>
  </div>;
}
