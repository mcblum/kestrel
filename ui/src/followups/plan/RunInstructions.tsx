// The words that say how a run is to go: for one run before its list is reviewed (again), and the user's default for
// every new one. An agent reads them as the list is reviewed; what it made of them is on the plan (RunPolicy.tsx).
import { Fragment, useId, useState, type ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';
import { hostTerms, RUN_INSTRUCTIONS_MAX, type RunInstructions, type RunSettings } from '@kestrel/agent-contract/core';
import { PageSection } from '../../components/PageSection.tsx';
import { SaveBar } from '../../components/SaveBar.tsx';
import { SettingRow } from '../../components/SettingRow.tsx';
import { useRemembered } from '../../factories/remembered.ts';
import { PageHeader } from '../../pages/PageHeader.tsx';
import { guardLeave, useDraft } from '../../unsaved.ts';
import { saveRunDefaults, useRunDefaults, type RunDefaults } from './run-instructions.ts';
import { policyLines } from './run-policy.ts';

const usual = (d: RunDefaults): string => d.text ?? d.builtIn;

function Back({ label, go }: { label: string; go: () => void }) {
  return <button type="button" className="link-button plan-back" onClick={go}><ArrowLeft aria-hidden /> {label}</button>;
}

/** The run settings saved from a plan: what they are, and the way back to none. They are changed on a plan, where they are seen at work. */
function SavedSettings({ settings }: { settings: RunSettings }) {
  const [isRemoving, setRemoving] = useState(false);
  const remove = async () => {
    setRemoving(true);
    await saveRunDefaults({ settings: null });
    setRemoving(false);
  };
  return <PageSection title="Default run settings" headingAction={<button type="button" className="secondary-button small" disabled={isRemoving} onClick={() => void remove()}>Remove default settings</button>}>
    <div className="run-policy">
      <p className="plan-hint">How every new run is set up, whatever its instructions say. Saved from a plan, and changed for one run on its plan.</p>
      <dl>{policyLines(settings, hostTerms(null), 1).map((line) => <Fragment key={line.part}><dt>{line.label}</dt><dd><span>{line.says}</span></dd></Fragment>)}</dl>
    </div>
  </PageSection>;
}

/** The default's editor, on a run's page and in Settings. It is saved by the Save bar of the screen it is on. */
export function DefaultsForm({ defaults }: { defaults: RunDefaults }) {
  const saved = usual(defaults);
  const [typed, setTyped] = useState<string | null>(null);
  const id = useId();
  const value = typed ?? saved;
  const isBuiltIn = value.trim() === defaults.builtIn.trim();
  const anchor = useDraft({
    what: 'run instructions', changed: value !== saved, problem: value.trim() ? null : 'Write the instructions, or restore the Kestrel default.',
    discard: () => setTyped(null),
    save: async () => {
      // Kestrel's own words are kept as "none of my own", so a later Kestrel's better ones are used.
      const isSaved = await saveRunDefaults({ text: isBuiltIn ? null : value });
      if (isSaved) setTyped(null);
      return isSaved;
    },
  });
  return <>
    <SettingRow stacked label="Instructions for every new run" htmlFor={id}>
      <span ref={anchor} className="draft-anchor" />
      <textarea id={id} className="form-control" rows={6} maxLength={RUN_INSTRUCTIONS_MAX} value={value} onChange={(e) => setTyped(e.target.value)} />
    </SettingRow>
    <div className="plan-panel-actions"><button type="button" className="secondary-button small" disabled={isBuiltIn} onClick={() => setTyped(defaults.builtIn)}>Restore Kestrel default</button></div>
    {defaults.settings && <SavedSettings settings={defaults.settings} />}
    {!isBuiltIn && <PageSection title="Kestrel default"><p>{defaults.builtIn}</p></PageSection>}
  </>;
}

/** The user's own default, and Kestrel's to go back to. */
export function DefaultInstructions({ back }: { back: () => void }) {
  const defaults = useRunDefaults();
  return <div className="page column narrow inbox-page plan-page run-text">
    <div className="plan-top"><Back label="Back to this run" go={() => guardLeave(back, 'all')} />
      <PageHeader title="Defaults for new runs" line="Existing plans keep their instructions and settings." /></div>
    {defaults.state === 'ready' ? <><DefaultsForm defaults={defaults.value} /><SaveBar sticky /></> : <p className="plan-hint" role="status">{defaults.state === 'loading' ? 'Loading…' : defaults.reason}</p>}
  </div>;
}

/** The instructions of one run, before its list is reviewed. `held`: what its plan was made with, if it has one. */
export function RunInstructionsPage({ id, title, held, busy, review, back, manage, computer }: {
  id: string;
  title: string;
  held: RunInstructions | undefined;
  busy: boolean;
  /** Has the list reviewed by these words; null: by the user's default. `taken`: call it once it was, however long that takes. */
  review: (text: string | null, taken: () => void) => void;
  back: { label: string; go: () => void };
  manage: () => void;
  /** Where the run's orchestrator goes, while that can still be chosen. */
  computer?: ReactNode;
}) {
  const defaults = useRunDefaults();
  // Kept until it is sent or cancelled.
  const [draft, setDraft] = useRemembered(`run.${id}.instructions`, '');
  // Marked, so that an emptied field is not taken for an untouched one.
  const typed = draft.startsWith('=') ? draft.slice(1) : null;
  const setTyped = (text: string | null) => setDraft(text === null ? '' : `=${text}`);
  const known = defaults.state === 'ready' ? defaults.value : null;
  const value = typed ?? (held?.from === 'run' ? held.text : known ? usual(known) : held?.text ?? '');
  const isUsual = known !== null && value.trim() === usual(known).trim();
  const mine = known?.text != null;
  const cancel = () => { setTyped(null); back.go(); };
  const send = () => review(isUsual ? null : value, () => setTyped(null));
  return <div className="page column narrow inbox-page plan-page run-text">
    <div className="plan-top"><Back label={back.label} go={back.go} />
      <PageHeader title="Run instructions" line={`${title} · Changes here apply to this run only.`} actions={<button type="button" className="secondary-button small" onClick={manage}>Edit defaults</button>} /></div>
    {computer}
    <label className="plan-field"><span aria-hidden>Instructions for this run</span>
      <textarea aria-label="Instructions for this run" className="form-control" rows={6} maxLength={RUN_INSTRUCTIONS_MAX} value={value} onChange={(e) => setTyped(e.target.value)} /></label>
    <div className="plan-panel-actions"><button type="button" className="secondary-button small" disabled={known === null || isUsual} onClick={() => setTyped(usual(known!))}>{mine ? 'Use my default' : 'Use Kestrel default'}</button></div>
    <div className="run-text-foot">
      <button type="button" className="secondary-button" onClick={cancel}>Cancel</button>
      <button type="button" className="primary-button" disabled={busy || !value.trim()} onClick={send}>{busy ? 'Starting…' : 'Review plan'}</button>
    </div>
    {known && !isUsual && <PageSection title={mine ? 'Your default' : 'Kestrel default'}><p>{usual(known)}</p></PageSection>}
  </div>;
}
