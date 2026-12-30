// How a run will work: the policy the review read from the user's instructions, before Start and after it. The server
// can tell only that the words quoted are the user's own, never that they were understood, so each authority stands
// beside its words, and what was unclear is said. What is shown is what Start sends (PlanPage.tsx). A change is made in
// the same list, a choice a line, and goes through the plan's own `policy`. The instructions stand above it, free words
// of their own: a line that is not what they were read as says both, and neither changes the other.
import { useState, type ReactNode } from 'react';
import { GitFork, ScrollText, TriangleAlert } from 'lucide-react';
import type { HostTerms, RunInstructions, RunPolicy } from '@kestrel/agent-contract/core';
import { samePolicy, settingsOf, type PolicyChange } from '@kestrel/factories';
import { saveRunDefaults, useRunDefaults } from './run-instructions.ts';
import { differsWords, grantWords, INSTRUCTIONS_FROM, policyLines, type PolicyLine } from './run-policy.ts';

function Line({ line, set }: { line: PolicyLine; set: ((change: PolicyChange) => void) | null }) {
  return <>
    <dt>{line.label}</dt>
    <dd data-authority={line.isAuthority || undefined}>
      {set ? <select className="form-control" aria-label={line.label} value={line.value} disabled={line.off !== null} title={line.off ?? undefined} onChange={(e) => {
        const choice = line.choices.find((c) => c.value === e.target.value);
        if (choice) set(choice.set);
      }}>{line.choices.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</select> : <span>{line.says}</span>}
      {set && line.off && <small>{line.off}</small>}
      {line.read && <small className="run-differs">Instructions read as “{line.read}”. This run is set to “{line.choices.find((c) => c.value === line.value)?.label}”.</small>}
      {line.because && <small>From your instructions: “{line.because}”</small>}
    </dd>
  </>;
}

/** The words a run goes by, whole, with where they come from and the way to change them. */
export function InstructionsPanel({ instructions, action }: { instructions: RunInstructions; action: ReactNode }) {
  return <section className="plan-panel run-policy" aria-label="Run instructions">
    <ScrollText aria-hidden />
    <div>
      <p><strong>Instructions</strong><small>{INSTRUCTIONS_FROM[instructions.from]}</small></p>
      <p className="run-words" tabIndex={0} role="group" aria-label="Text of the instructions">{instructions.text}</p>
    </div>
    <div className="plan-panel-actions">{action}</div>
  </section>;
}

export function PolicyPanel({ policy, tracks, terms, set }: {
  policy: RunPolicy;
  /** How many tracks the work chosen is in. */
  tracks: number;
  terms: HostTerms;
  set: (change: PolicyChange) => void;
}) {
  const defaults = useRunDefaults();
  const [isEditing, setEditing] = useState(false);
  const [isDefault, setDefault] = useState(false);
  const [isSaving, setSaving] = useState(false);
  const isGranted = policy.granted !== undefined;
  const grant = grantWords(policy, terms, isGranted);
  const lines = policyLines(policy, terms, tracks);
  const differs = differsWords(policy, lines);
  // A server from before there were saved settings does not say whether there are any.
  const saved = defaults.state === 'ready' ? defaults.value.settings : undefined;
  const isUsual = saved != null && samePolicy(saved, policy);
  const close = () => { setEditing(false); setDefault(false); };
  const done = async () => {
    if (!isDefault || isUsual) return close();
    setSaving(true);
    const isSaved = await saveRunDefaults({ settings: settingsOf(policy) });
    setSaving(false);
    if (isSaved) close();
  };
  return <section className="plan-panel run-policy" aria-label="How this run will work" data-granting={grant !== null || undefined}>
    <GitFork aria-hidden />
    <div>
      <p><strong>{isGranted ? 'How this run works' : 'How this run will work'}</strong>{differs && <small>{differs}</small>}</p>
      <dl data-changing={isEditing || undefined}>{lines.map((line) => <Line key={line.part} line={line} set={isEditing ? set : null} />)}</dl>
      {policy.notes?.length ? <ul className="run-notes" aria-label="What was unclear">{policy.notes.map((note) => <li key={note}>{note}</li>)}</ul> : null}
      {grant && <div className="run-grant" role="status"><TriangleAlert aria-hidden /><strong>{grant}</strong></div>}
      {isEditing && saved !== undefined && (isUsual ? <p className="run-default"><small>These are your default settings for new runs.</small></p> : <label className="run-default">
        <input type="checkbox" className="listing-check" checked={isDefault} disabled={isSaving} onChange={(e) => setDefault(e.target.checked)} />
        <span>Save as my default for new runs<small>Every new run starts with these, whatever its instructions say.</small></span>
      </label>)}
    </div>
    <div className="plan-panel-actions">
      <button type="button" className="secondary-button small" aria-expanded={isEditing} disabled={isSaving} onClick={() => (isEditing ? void done() : setEditing(true))}>{!isEditing ? 'Edit run settings' : isSaving ? 'Saving…' : isDefault && !isUsual ? 'Save as default' : 'Done'}</button>
    </div>
  </section>;
}
