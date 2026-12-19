// The card by which a workflow asks a person for input, as Design drew it (design/workflow-inputs, signed off "Looks
// right"): a gate's question with only its ways (as light as a yes or no), with a form (one choice that decides the way,
// a mixed form, a long one that scrolls inside the card with its action and destination always in sight), or the options
// a run waits for before its first stage. The same card is docked in the conversation (compact) and on the run's page.
// Its draft is kept per card through the app's drafts (askDrafts.ts) and goes when it is answered. Once answered it is a
// receipt (what was chosen, by whom, when, and where the run went); a run another computer holds says where to answer;
// a run paused at it says Resume. Red pauses the run at a gate, or cancels a start; yellow folds it to one row; green
// widens it. Every state's look is in design/workflow-inputs/screens.
import { memo, useMemo, type ReactNode } from 'react';
import { ArrowRight, Workflow } from 'lucide-react';
import { asGatePayload, firstMissing, gateButtons, missingWords, nextStageOf, stageNameOf, START_OPTIONS, type GatePayload } from '@kestrel/server/workflow-gates';
import { checkAnswers, unanswered, valueProblem, type AnswerValue, type Field } from '@kestrel/agent-contract/shared/workflow-fields';
import { picksOwnWay } from '@kestrel/agent-contract/shared/workflow';
import type { Run, RunStep } from '@kestrel/agent-contract/shared/workflow-run';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';
import { useCardMinimized } from '../cardMinimized.ts';
import { useApp, useCardSubmission } from '../store.ts';
import { suggestionActions } from '../suggestionsApi.ts';
import { useRunTitle } from '../factories/runTitles.ts';
import { useRemembered } from '../factories/remembered.ts';
import { InteractionCard } from './InteractionCard.tsx';
import { SummaryCard } from './InlineCard.tsx';
import { answersOf, askDraftId, firstDraft, type Draft } from './gateDraft.ts';
import { clearAskDraft, useAskDraft } from './askDrafts.ts';
import { answerShown } from '../factories/floorModel.ts';
import '../styles/workflow-ask.css';
import { NOT_STARTED, PAUSE_RUN } from '../cardCancels.ts';

/** From this many fields a form says how many it has above them (the long form). */
const COUNT_FROM = 8;

const NO_RUNS: readonly Run[] = [];
/** The run a card is about, from the one store. */
export const useRunOf = (runId: string): Run | undefined => useApp((s) => (s.workflows?.runs ?? NO_RUNS).find((r) => r.id === runId));

/** The question's first line is the card's title; what follows it is said in its body. */
function splitQuestion(question: string): { title: string; more: string } {
  const [first = '', ...rest] = question.trim().split('\n');
  return { title: first.trim(), more: rest.join('\n').trim() };
}

function Required({ empty }: { empty: boolean }) {
  return <small className={empty ? 'wa-required wa-error' : 'wa-required'}>Required</small>;
}

/** One field as drawn: its label (and Required), its help, and its control. */
export function AskField({ field, value, busy, onChange }: { field: Field; value: Draft[string] | undefined; busy: boolean; onChange: (value: Draft[string]) => void }) {
  const empty = !!field.required && (value === undefined || value === '' || (Array.isArray(value) && value.length === 0));
  const id = `wa-${field.id}`;
  const text = typeof value === 'string' ? value : '';
  const invalid = empty || (field.kind === 'number' && text !== '' && valueProblem(field, Number(text)) !== null);
  return <fieldset className="wa-field">
    <legend>{field.label}{field.required && <Required empty={empty} />}</legend>
    {field.help && <small className="wa-hint">{field.help}</small>}
    {field.kind === 'choice' ? <div className="wa-choices" role="radiogroup" aria-label={field.label}>
      {field.values?.map((v) => <label key={v.id} className="wa-option">
        <input type="radio" name={id} checked={value === v.id} disabled={busy} onChange={() => onChange(v.id)} />
        <span><b>{v.label}</b>{v.help && <small>{v.help}</small>}</span>
      </label>)}
    </div>
    : field.kind === 'choices' ? <div className="wa-checks">{field.values?.map((v) => {
      const picked = Array.isArray(value) ? value : [];
      return <label key={v.id}><input type="checkbox" checked={picked.includes(v.id)} disabled={busy} onChange={(e) => onChange(e.target.checked ? [...picked, v.id] : picked.filter((p) => p !== v.id))} />{v.label}</label>;
    })}</div>
    : field.kind === 'toggle' ? <label className="wa-check"><input type="checkbox" aria-label={field.label} checked={value === true} disabled={busy} onChange={(e) => onChange(e.target.checked)} />{value === true ? 'On' : 'Off'}</label>
    : field.kind === 'text' && field.multiline ? <textarea className="wa-entry" aria-label={field.label} aria-required={!!field.required} aria-invalid={invalid} rows={4} maxLength={field.max} value={text} disabled={busy} onChange={(e) => onChange(e.target.value)} />
    : <input className="wa-entry" aria-label={field.label} aria-required={!!field.required} aria-invalid={invalid} type={field.kind === 'number' ? 'number' : 'text'}
      min={field.min} max={field.kind === 'number' ? field.max : undefined} maxLength={field.kind === 'text' ? field.max : undefined} step={field.kind === 'number' ? (field.whole ? 1 : 'any') : undefined}
      value={text} disabled={busy} onChange={(e) => onChange(e.target.value)} />}
  </fieldset>;
}

/** "→ Next Review changes": where the run goes, in the body of a receipt or a start. */
export function NextLine({ to }: { to: string }) {
  return <div className="wa-next"><ArrowRight aria-hidden /> Next <b>{to}</b></div>;
}

/** The status beside the card's controls: an amber dot while it waits on you. */
export function Signal({ text, waiting }: { text: string; waiting: boolean }) {
  return <span className={waiting ? 'wa-signal wa-waiting' : 'wa-signal'}>{text}</span>;
}

/** Shown or hidden run history, where the card is: the page's own section, or a list under a docked card. */
export interface HistoryToggle {
  shown: boolean;
  toggle: () => void;
}

function HistoryButton({ history }: { history: HistoryToggle | undefined }) {
  if (!history) return null;
  return <div className="interaction-card-actions"><button type="button" className="secondary-button" onClick={history.toggle}>{history.shown ? 'Hide run history' : 'View run history'}</button></div>;
}

interface Common {
  run: Run | undefined;
  docked: boolean;
  history?: HistoryToggle;
}

/** The context line under the title: workflow · run · stage. */
function useContext(gate: Pick<GatePayload, 'workflow' | 'stageName'>, run: Run | undefined): string {
  const titleOf = useRunTitle();
  return [gate.workflow, run ? titleOf(run) : null, gate.stageName].filter(Boolean).join(' · ');
}

const minimizedKey = (gate: Pick<GatePayload, 'runId' | 'stage'>) => `workflow-ask.${gate.runId}.${gate.stage || 'options'}`;

/** The card while the run waits on it here. `onAnswer` answers with a button and the form's answers; `onExit` is the red. */
export function AskCard({ gate, run, docked, busy = false, onAnswer, onExit }: Common & { gate: GatePayload; busy?: boolean; onAnswer: (button: string, answers: Record<string, unknown>) => void; onExit: () => void }) {
  const form = gate.form ?? [];
  const draftId = askDraftId(gate.runId, gate.stage);
  const initial = useMemo(() => firstDraft(form, gate.given), [form, gate.given]);
  const draft = useAskDraft(draftId, initial);
  const [minimized, minimize] = useCardMinimized(minimizedKey(gate));
  const [wide, setWide] = useRemembered(`ask-wide.${gate.runId}.${gate.stage || 'options'}`, '0');
  const context = useContext(gate, run);
  const titleOf = useRunTitle();
  const { title, more } = splitQuestion(gate.question);
  const answers = answersOf(form, draft.values);
  const missing = unanswered(form, answers);
  const checked = checkAnswers(form, answers, 'The answers');
  const blocked = busy || missing.length > 0 || !checked.ok;
  const next = run ? nextStageOf(run, gate, checked.ok ? checked.answers : (answers as Record<string, AnswerValue>)) : null;
  const ask = firstMissing(form, answers);
  const arrival = useApp((s) => s.factories?.arrivals?.find((a) => a.runs.includes(gate.runId)));
  const intro = gate.options && run && run.input.kind !== 'session' && run.input.kind !== 'you'
    ? `${arrival?.decision === 'routed' ? 'The foreman selected this workflow.' : `${run.input.from ?? 'An input'} brought this request in.`} Supply the missing option to begin.`
    : more;
  const answer = (button: string) => {
    onAnswer(button, answers);
    clearAskDraft(draftId);
  };
  const buttons = [...gateButtons(gate)].sort((a, b) => Number(!!a.primary) - Number(!!b.primary));
  const lead = form.length > 0 && (ask && (gate.options || gate.auto) && ask.kind === 'choice' ? missingWords(ask) : next ? `Next · ${stageNameOf(run!.def, next)}` : null);
  return <InteractionCard title={title} compact={docked} className={wide === '1' ? 'workflow-ask wa-wide' : 'workflow-ask'} label={docked ? undefined : gate.options ? 'Run options' : 'Workflow gate'}
    headerAction={<Signal text={busy ? 'Sending…' : 'Waiting on you'} waiting={!busy} />} context={context} busy={busy}
    minimized={minimized} onMinimize={minimize}
    minimizedStatus={{ marker: <span className="wa-dot" />, title: gate.stageName, preview: [run ? titleOf(run) : gate.workflow, draft.kept ? 'Draft saved' : null].filter(Boolean).join(' · ') }}
    cancel={gate.options ? NOT_STARTED : PAUSE_RUN} onExit={onExit}
    resize={{ label: wide === '1' ? 'Reduce card' : 'Enlarge card', onClick: () => setWide(wide === '1' ? '0' : '1') }} expanded={wide === '1'}
    footer={<div className="wa-foot">
      {lead && <span className="wa-foot-next"><ArrowRight aria-hidden /> {lead}</span>}
      <div className="interaction-card-actions">{buttons.map((b) => <button type="button" key={b.id} className={b.primary ? 'primary-button' : 'secondary-button'} disabled={form.length > 0 ? blocked : busy} onClick={() => answer(b.id)}>{b.label}</button>)}</div>
    </div>}>
    <div className={form.length ? 'wa-body wa-form' : 'wa-body'}>
      {intro && <p className={form.length ? 'wa-intro' : undefined}>{intro}</p>}
      {form.length >= COUNT_FROM && <p className="wa-count">{gate.stageName} · {form.length} fields</p>}
      {form.map((field) => <AskField key={field.id} field={field} value={draft.values[field.id]} busy={busy} onChange={(value) => draft.set({ ...draft.values, [field.id]: value })} />)}
    </div>
  </InteractionCard>;
}

/** A run another computer holds, waiting on this card: it is answered there. */
export function RemoteAskCard({ gate, run, docked, history, machine }: Common & { gate: GatePayload; machine: string }) {
  const context = useContext(gate, run);
  const [minimized, minimize] = useCardMinimized(minimizedKey(gate));
  return <InteractionCard title={splitQuestion(gate.question).title} compact={docked} className="workflow-ask" label={docked ? undefined : gate.options ? 'Run options' : 'Workflow gate'}
    headerAction={<Signal text={`Waiting on ${machine}`} waiting={false} />} context={context} onExit={null}
    minimized={minimized} onMinimize={minimize} minimizedStatus={{ marker: <span className="wa-dot" />, title: gate.stageName, preview: `Waiting on ${machine}` }}
    footer={<HistoryButton history={history} />}>
    <p>Open this run on <b>{machine}</b> to answer the {gate.stageName.toLowerCase()}.</p>
  </InteractionCard>;
}

/** The card of a run paused at it: Resume returns to the decision, with the answers kept. */
export function PausedAskCard({ gate, run, docked, onResume }: Common & { gate: GatePayload; onResume: () => void }) {
  const context = useContext(gate, run);
  return <InteractionCard title="Run paused" compact={docked} className="workflow-ask" label={docked ? undefined : 'Workflow gate'}
    headerAction={<Signal text="Paused" waiting={false} />} context={context} onExit={null}
    footer={<div className="interaction-card-actions"><button type="button" className="primary-button" onClick={onResume}>Resume at {gate.stageName}</button></div>}>
    <p>Resume to return to this decision with your answers.</p>
  </InteractionCard>;
}

/** What a gate's answer recorded, for its receipt: the way's words, the answers in words, and the stage it went to. */
export function receiptOf(run: Run, step: RunStep): { title: string; rows: [string, string][]; next: string | null } {
  const stage = run.def.stages[step.stage];
  const form = stage?.form ?? [];
  const given = run.answers[step.stage] ?? {};
  const rows = form.flatMap((f): [string, string][] => (given[f.id] === undefined ? [] : [[f.label, answerShown(f, given[f.id])]]));
  const ways = stage?.to ?? [];
  const chose = !stage || picksOwnWay(stage) || ways.length < 2 ? null : ways.find((t) => t.stage === step.to);
  return { title: chose?.when || 'Answers recorded', rows, next: step.to ? stageNameOf(run.def, step.to) : null };
}

const timeOf = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const dayOf = (at: number) => (new Date(at).toDateString() === new Date().toDateString() ? 'Today' : new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));

/** "You · Today, 10:42 AM". */
export const byLine = (at: number): string => `You · ${dayOf(at)}, ${timeOf(at)}`;

/** An answered gate: what was chosen, by whom and when, and where the run went. Yellow and green only. */
export function GateReceipt({ run, step, docked, history }: Common & { run: Run; step: RunStep }) {
  const receipt = receiptOf(run, step);
  const stageName = run.def.stages[step.stage]?.name ?? step.stage;
  const context = useContext({ workflow: run.def.name, stageName }, run);
  const [minimized, minimize] = useCardMinimized(`workflow-ask.${run.id}.${step.stage}.${step.at}`);
  const [wide, setWide] = useRemembered(`ask-wide.${run.id}.${step.stage}.${step.at}`, '0');
  return <InteractionCard title={receipt.title} compact={docked} className={wide === '1' ? 'workflow-ask wa-wide' : 'workflow-ask'} label={docked ? undefined : 'Workflow gate'}
    headerAction={<Signal text="Recorded" waiting={false} />} context={context} onExit={null}
    resize={{ label: wide === '1' ? 'Reduce card' : 'Enlarge card', onClick: () => setWide(wide === '1' ? '0' : '1') }} expanded={wide === '1'}
    minimized={minimized} onMinimize={minimize} minimizedStatus={{ title: stageName, preview: 'Decision recorded' }}
    footer={<HistoryButton history={history} />}>
    <div className="wa-body">
      <p className="wa-by">{byLine(step.at)}</p>
      {receipt.rows.length > 0 && <dl className="wa-answers">{receipt.rows.map(([k, v]) => <Row key={k} k={k} v={v} />)}</dl>}
      {receipt.next && <NextLine to={receipt.next} />}
    </div>
  </InteractionCard>;
}

function Row({ k, v }: { k: string; v: ReactNode }) {
  return <><dt>{k}</dt><dd>{v}</dd></>;
}

/** The gate card docked in the conversation, from its suggestion (`factory-gate`, server workflows/gate-kind.ts). */
export const WorkflowGateCard = memo(function WorkflowGateCard({ sessionId, suggestion }: { sessionId: string; suggestion: Suggestion }) {
  const gate = asGatePayload(suggestion.payload);
  const run = useRunOf(gate?.runId ?? '');
  const submission = useCardSubmission(sessionId, 'suggestion', suggestion.id);
  if (!gate) return null;
  return <AskCard gate={gate} run={run} docked busy={!!submission && !submission.sent}
    onAnswer={(button, answers) => void suggestionActions.answer(sessionId, suggestion.id, button, undefined, undefined, gate.form?.length ? JSON.stringify(answers) : undefined)}
    onExit={() => void suggestionActions.dismiss(sessionId, suggestion.id)} />;
});

export { START_OPTIONS };

/**
 * A gate card where it was raised in the conversation, once answered: its receipt, from the run's own record of the
 * answer (stoplights as drawn, not the transcript's inline shell), with the run's history under it on request; the
 * quiet line any card leaves when the run is not held here or the card asked for options or was put away.
 */
export const GateSuggestionReceipt = memo(function GateSuggestionReceipt({ suggestion, fallback, historyOf }: { suggestion: Suggestion; fallback: ReactNode; historyOf: (run: Run) => ReactNode }) {
  const gate = asGatePayload(suggestion.payload);
  const run = useRunOf(gate?.runId ?? '');
  const [shown, show] = useRemembered(`gate-history.${suggestion.id}`, '0');
  const step = gate && run && suggestion.state === 'answered' && !gate.options
    ? run.history.find((h) => h.stage === gate.stage && h.outcome === 'answered' && h.at >= suggestion.createdAt)
    : undefined;
  if (!run || !step) return <>{fallback}</>;
  return <div className="wa-receipt">
    <GateSummary run={run} step={step} history={{ shown: shown === '1', toggle: () => show(shown === '1' ? '0' : '1') }} />
    {shown === '1' && historyOf(run)}
  </div>;
});

/**
 * An answered gate in the conversation, as a summary (design/card-style-guide/inline.md): the workflow and stage,
 * Recorded, what was chosen, by whom, when and where the run went, the answers as a change list, and the run's
 * history on request.
 */
export function GateSummary({ run, step, history }: { run: Run; step: RunStep; history: HistoryToggle }) {
  const receipt = receiptOf(run, step);
  const stageName = run.def.stages[step.stage]?.name ?? step.stage;
  return <SummaryCard className="gate-summary" icon={<Workflow aria-hidden />} type={`${run.def.name} · ${stageName}`} status={{ text: 'Recorded' }}
    subject={receipt.title} meta={`${byLine(step.at)}${receipt.next ? ` · Next step is ${receipt.next}` : ''}`} rows={receipt.rows}
    action={<button type="button" className="secondary-button" aria-expanded={history.shown} onClick={history.toggle}>{history.shown ? 'Hide run history' : 'View run history'}</button>} />;
}
