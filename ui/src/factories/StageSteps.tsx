// The steps after a stage as a definition has them (design/workflow-steps, "release"): an icon by what a step does, its
// name, where it goes, when it runs, its condition and that it is required. The Stage flow's rows, an opened stage and a
// stage's page all list them so. A leading label says which list they are in, so another one can stand beside it.
import { Bell, Database, ListChecks, type LucideIcon } from 'lucide-react';
import { stepFactWords, type StepFact } from '@kestrel/factories';
import './stage-steps.css';

const ICON: Record<StepFact['action'], LucideIcon> = { notify: Bell, store: Database, followup: ListChecks };

export function StepIcon({ action, size = 14 }: { action: StepFact['action']; size?: number }) {
  const Icon = ICON[action];
  return <Icon className="step-icon" size={size} aria-hidden />;
}

/** `says`: with what each sends or writes under it. In spans, as a folded row is one button. */
export function StageSteps({ label, steps, says = false }: { label?: string; steps: readonly StepFact[]; says?: boolean }) {
  if (steps.length === 0) return null;
  return <span className={`stage-steps${label ? ' labelled' : ''}`}>
    {label && <span className="stage-steps-label">{label}</span>}
    <span className="stage-steps-list">{steps.map((step) => <span className="stage-step" key={step.id}>
      <StepIcon action={step.action} />
      <span><span className="stage-step-name">{step.name}</span> · {stepFactWords(step)}{says && step.says && <span className="stage-step-says">{step.says}</span>}</span>
    </span>)}</span>
  </span>;
}
