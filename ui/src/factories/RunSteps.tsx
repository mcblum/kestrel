// The steps after a stage's work, as a visit of a run left them (design/workflow-steps, "run" and "stopping"): a mark, the
// step's name and what it did, why it failed or why it was left out. One list for the split under the Stage flow and for
// a run's history. A step that failed is red; the visit it belongs to keeps its own mark.
import { CircleCheck, CircleMinus, CircleX, Clock3, type LucideIcon } from 'lucide-react';
import type { StepRow } from '@kestrel/factories';
import './run-steps.css';

const ICON: Record<Exclude<StepRow['state'], 'running'>, LucideIcon> = { waiting: Clock3, done: CircleCheck, failed: CircleX, 'left out': CircleMinus, 'not run': CircleMinus };
const LABEL: Record<StepRow['state'], string> = { waiting: 'Waiting', running: 'Under way', done: 'Done', failed: 'Failed', 'left out': 'Left out', 'not run': 'Not run' };

function StepMark({ state }: { state: StepRow['state'] }) {
  if (state === 'running') return <span className="run-mark live" role="img" aria-label={LABEL.running}><span className="working-pulse" /></span>;
  const Icon = ICON[state];
  return <Icon className="run-mark" size={16} role="img" aria-label={LABEL[state]} />;
}

export function RunSteps({ steps }: { steps: readonly StepRow[] }) {
  return <ul className="run-steps">
    {steps.map((step) => <li key={step.id} data-state={step.state}><StepMark state={step.state} /><span><b>{step.name}</b>{step.line && ` · ${step.line}`}</span></li>)}
  </ul>;
}
