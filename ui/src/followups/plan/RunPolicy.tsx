// How a run will work: the policy the review read from the user's instructions, before Start and after it. The server
// can tell only that the words quoted are the user's own, never that they were understood, so each authority stands
// beside its words, and what was unclear is said. What is shown is what Start sends (PlanPage.tsx). A change is made in
// the same list, a choice a line, and goes through the plan's own `policy`.
import { useState, type ReactNode } from 'react';
import { GitFork, TriangleAlert } from 'lucide-react';
import type { HostTerms, RunInstructions, RunPolicy } from '@kestrel/agent-contract/core';
import type { PolicyChange } from '@kestrel/factories';
import { grantWords, INSTRUCTIONS_FROM, policyLines, type PolicyLine } from './run-policy.ts';

function Line({ line, set }: { line: PolicyLine; set: ((change: PolicyChange) => void) | null }) {
  return <>
    <dt>{line.label}</dt>
    <dd data-authority={line.isAuthority || undefined}>
      {set ? <select className="form-control" aria-label={line.label} value={line.value} disabled={line.off !== null} title={line.off ?? undefined} onChange={(e) => {
        const choice = line.choices.find((c) => c.value === e.target.value);
        if (choice) set(choice.set);
      }}>{line.choices.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</select> : <span>{line.says}</span>}
      {set && line.off && <small>{line.off}</small>}
      {line.because && <small>From your instructions: “{line.because}”</small>}
    </dd>
  </>;
}

export function PolicyPanel({ policy, instructions, tracks, terms, set, actions }: {
  policy: RunPolicy;
  instructions: RunInstructions | undefined;
  /** How many tracks the work chosen is in. */
  tracks: number;
  terms: HostTerms;
  set: (change: PolicyChange) => void;
  actions?: ReactNode;
}) {
  const [isChanging, setChanging] = useState(false);
  const isGranted = policy.granted !== undefined;
  const grant = grantWords(policy, terms, isGranted);
  return <section className="plan-panel run-policy" aria-label="How this run will work" data-granting={grant !== null || undefined}>
    <GitFork aria-hidden />
    <div>
      <p><strong>{isGranted ? 'How this run works' : 'How this run will work'}</strong>{instructions && <small>{INSTRUCTIONS_FROM[instructions.from]}</small>}</p>
      <dl data-changing={isChanging || undefined}>{policyLines(policy, terms, tracks).map((line) => <Line key={line.part} line={line} set={isChanging ? set : null} />)}</dl>
      {policy.notes?.length ? <ul className="run-notes" aria-label="What was unclear">{policy.notes.map((note) => <li key={note}>{note}</li>)}</ul> : null}
      {grant && <div className="run-grant" role="status"><TriangleAlert aria-hidden /><strong>{grant}</strong></div>}
    </div>
    <div className="plan-panel-actions">
      <button type="button" className="secondary-button small" aria-expanded={isChanging} onClick={() => setChanging(!isChanging)}>{isChanging ? 'Done' : 'Change'}</button>
      {actions}
    </div>
  </section>;
}
