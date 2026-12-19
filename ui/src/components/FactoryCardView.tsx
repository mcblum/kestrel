// A Factory Card (docs/designs/factory-cards.md), drawn natively from its checked payload: the blocks a template declares
// filled with a stage's data, never markup, links, styles or anything an agent wrote beyond plain values. A decision card
// offers only the decisions in its payload, each sent with the revision it was made on; the server checks that revision,
// the note and the expiry again, so what is drawn here never decides on its own. Approve is not offered while the card is
// incomplete, withheld or expired. A report card has nothing to decide: Done puts it away. Red on a decision card pauses
// the run at the gate, never a decision; yellow folds it; green widens it.
import { memo, useMemo, type ReactNode } from 'react';
import { Diff, Hunk, parseDiff } from 'react-diff-view';
import 'react-diff-view/style/index.css';
import { asCardPayload, type CardPayload } from '@kestrel/agent-contract/shared/factory-card-payload';
import { CARD_NOTE_MAX, type CardBlock, type CardDecision } from '@kestrel/agent-contract/shared/factory-cards';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';
import { useCardMinimized } from '../cardMinimized.ts';
import { useCardSubmission } from '../store.ts';
import { suggestionActions } from '../suggestionsApi.ts';
import { useRemembered } from '../factories/remembered.ts';
import { InteractionCard } from './InteractionCard.tsx';
import { AskField, Signal, useRunOf } from './WorkflowAskCard.tsx';
import { answersOf, askDraftId, firstDraft } from './gateDraft.ts';
import { clearAskDraft, useAskDraft } from './askDrafts.ts';
import '../styles/factory-card-view.css';
import { PAUSE_RUN } from '../cardCancels.ts';

const NOTE = '__note';
/** A time slot's value as a card carries it (ISO 8601), drawn in local time. */
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/** A patch as a card carries it (its hunks only), given the header react-diff-view reads. */
function patchFile(path: string, patch: string) {
  const header = `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n`;
  try {
    return parseDiff(header + patch)[0] ?? null;
  } catch {
    return null;
  }
}

function DiffBlock({ path, patch }: { path: string; patch: string }) {
  const file = useMemo(() => patchFile(path, patch), [path, patch]);
  return <figure className="fc-diff">
    <figcaption>{path}</figcaption>
    {file && file.hunks.length > 0
      ? <Diff viewType="unified" diffType={file.type} hunks={file.hunks}>{(hunks) => hunks.map((h) => <Hunk key={h.content} hunk={h} />)}</Diff>
      : <pre>{patch}</pre>}
  </figure>;
}

function Titled({ title, children }: { title?: string; children: ReactNode }) {
  return <section className="fc-block">{title && <h4>{title}</h4>}{children}</section>;
}

/** One block, by its type: every value is plain text. */
function Block({ block }: { block: CardBlock }) {
  switch (block.type) {
    case 'heading':
      return <h4 className="fc-heading">{block.text}</h4>;
    case 'text':
      return <p className="fc-text">{block.text}</p>;
    case 'fact':
      return <dl className={block.text.startsWith('sha256:') ? 'fc-fact fc-plan' : 'fc-fact'}><dt>{block.label}</dt><dd>{ISO_TIME.test(block.text) ? <time dateTime={block.text}>{new Date(block.text).toLocaleString()}</time> : block.text}</dd></dl>;
    case 'scope':
      return <Titled title={block.title}><ul className="fc-scope">{block.items.map((item, i) => <li key={i}><span>{item.label}</span>{item.detail && <small>{item.detail}</small>}</li>)}</ul></Titled>;
    case 'metrics':
      return <Titled title={block.title}><div className="fc-metrics">{block.items.map((m, i) => <div key={i} className="fc-metric"><b>{m.value}</b><span>{m.label}</span>{m.detail && <small>{m.detail}</small>}</div>)}</div></Titled>;
    case 'table':
      return <Titled title={block.title}><div className="fc-table-wrap" tabIndex={0}><table className="fc-table">
        <thead><tr>{block.columns.map((c, i) => <th key={i} scope="col">{c}</th>)}</tr></thead>
        <tbody>{block.rows.map((row, r) => <tr key={r}>{block.columns.map((_, c) => <td key={c}>{row[c] ?? ''}</td>)}</tr>)}</tbody>
      </table></div></Titled>;
    case 'risk':
      return <div className={`fc-risk fc-risk-${block.level}`}><b>{block.level[0]!.toUpperCase() + block.level.slice(1)} risk</b><span>{block.text}</span></div>;
    case 'evidence':
      return <Titled title={block.title}><ul className="fc-evidence">{block.items.map((e, i) => <li key={i}><b>{e.label}</b><span>{e.text}</span>{e.source && <small>{e.source}</small>}</li>)}</ul></Titled>;
    case 'diff':
      return <Titled>{block.files.map((f) => <DiffBlock key={f.path} path={f.path} patch={f.patch} />)}</Titled>;
    case 'chart': {
      const max = Math.max(...block.bars.map((b) => Math.abs(b.value)), 0) || 1;
      return <Titled title={block.title}><div className="fc-chart" role="img" aria-label={`${block.title ?? 'Chart'}: ${block.bars.map((b) => `${b.label} ${b.value}${block.unit ? ` ${block.unit}` : ''}`).join(', ')}`}>
        {block.bars.map((b, i) => <div key={i} className="fc-bar"><span>{b.label}</span><i style={{ inlineSize: `${(Math.abs(b.value) / max) * 100}%` }} /><b>{b.value}{block.unit ? ` ${block.unit}` : ''}</b></div>)}
      </div></Titled>;
    }
  }
}

/** A card's blocks, in order: what the factory page's preview and the run page draw too. */
export function CardBlocks({ blocks }: { blocks: readonly CardBlock[] }) {
  return <div className="fc-blocks">{blocks.map((b, i) => <Block key={i} block={b} />)}</div>;
}

/** Whether the template's blocks already show the plan digest or the expiry, so the card does not say it twice. */
const showsText = (blocks: readonly CardBlock[], match: (text: string) => boolean): boolean => blocks.some((b) => b.type === 'fact' && match(b.text));
const sameTime = (a: string, b: string | null): boolean => b !== null && Date.parse(a) === Date.parse(b);

/** The plan and expiry lines above the blocks, each only where no block of the template shows it already. */
function PlanLines({ payload }: { payload: CardPayload }) {
  const plan = payload.plan && !showsText(payload.blocks, (t) => t === payload.plan!.digest) ? payload.plan : null;
  const until = payload.expiresAt && !showsText(payload.blocks, (t) => sameTime(t, payload.expiresAt)) ? payload.expiresAt : null;
  return <>
    {plan && <dl className="fc-fact fc-plan"><dt>{plan.label}</dt><dd>{plan.digest}</dd></dl>}
    {until && <dl className="fc-fact"><dt>Valid until</dt><dd>{new Date(until).toLocaleString()}</dd></dl>}
  </>;
}

const isExpiredNow = (payload: CardPayload): boolean => payload.expiresAt !== null && Date.parse(payload.expiresAt) <= Date.now();

/** Why no decision that approves is offered now, or null. */
function heldBack(payload: CardPayload): string | null {
  if (payload.withheld) return payload.withheld;
  if (!payload.complete) return payload.incomplete ?? 'What this card shows is incomplete, so it cannot be approved.';
  if (isExpiredNow(payload)) return 'What this card shows has expired, so it can no longer be approved. Revise or decline it.';
  return null;
}

/** The decisions in reading order: what does not approve first, the primary last. */
const ordered = (decisions: readonly CardDecision[]): CardDecision[] => [...decisions].sort((a, b) => Number(!!a.primary) - Number(!!b.primary) || Number(a.role === 'approve') - Number(b.role === 'approve'));

/** What deciding sends: the decision, its note (trimmed, empty when it takes none) and the form's answers. */
export type OnDecide = (decision: CardDecision, note: string, answers: Record<string, unknown>) => void;

/** A card gate's decision card, docked (`compact`) or on the run's page; `busy` while an answer is on its way. */
export function DecisionCardView({ payload, compact, busy, onDecide, onExit }: { payload: CardPayload; compact: boolean; busy: boolean; onDecide: OnDecide; onExit: () => void }) {
  const form = payload.form ?? [];
  const draftId = `${askDraftId(payload.runId, payload.stage)}:${payload.revision}`;
  const initial = useMemo(() => ({ ...firstDraft(form, undefined), [NOTE]: '' }), [form]);
  const draft = useAskDraft(draftId, initial);
  const [minimized, minimize] = useCardMinimized(`factory-card.${payload.runId}.${payload.stage}`);
  const [wide, setWide] = useRemembered(`factory-card-wide.${payload.runId}.${payload.stage}`, '0');
  const run = useRunOf(payload.runId);
  const note = typeof draft.values[NOTE] === 'string' ? (draft.values[NOTE] as string) : '';
  const held = heldBack(payload);
  const offered = ordered(payload.decisions).filter((d) => !(held && d.role === 'approve'));
  const asksNote = offered.some((d) => d.note !== 'none');
  const answers = answersOf(form, draft.values);
  const decide = (d: CardDecision) => {
    onDecide(d, d.note === 'none' ? '' : note.trim(), answers);
    clearAskDraft(draftId);
  };
  const disabled = (d: CardDecision) => busy || (d.note === 'required' && !note.trim());
  return <InteractionCard title={payload.title} compact={compact} label={compact ? undefined : 'Factory card'} className={wide === '1' ? 'workflow-ask factory-card fc-wide' : 'workflow-ask factory-card'}
    headerAction={<Signal text={busy ? 'Sending…' : 'Waiting on you'} waiting={!busy} />} context={[payload.workflow, payload.stageName].join(' · ')} busy={busy}
    minimized={minimized} onMinimize={minimize} minimizedStatus={{ marker: <span className="wa-dot" />, title: payload.stageName, preview: payload.title }}
    cancel={PAUSE_RUN} onExit={onExit}
    resize={{ label: wide === '1' ? 'Reduce card' : 'Enlarge card', onClick: () => setWide(wide === '1' ? '0' : '1') }} expanded={wide === '1'}
    footer={<div className="interaction-card-actions">{offered.map((d) => <button type="button" key={d.id} className={d.primary && !held ? 'primary-button' : 'secondary-button'} disabled={disabled(d)} onClick={() => decide(d)}>{d.label}</button>)}</div>}>
    <div className="wa-body fc-body">
      {payload.summary && <p className="fc-summary">{payload.summary}</p>}
      <PlanLines payload={payload} />
      {held && <p className="fc-held" role="status">{held}</p>}
      <CardBlocks blocks={payload.blocks} />
      {form.map((field) => <AskField key={field.id} field={field} value={draft.values[field.id]} busy={busy} onChange={(value) => draft.set({ ...draft.values, [field.id]: value })} />)}
      {asksNote && <label className="wa-field fc-note">
        <span>Note {offered.some((d) => d.note === 'required') && <small className="wa-required">Required for {offered.filter((d) => d.note === 'required').map((d) => d.label).join(', ')}</small>}</span>
        <textarea className="wa-entry" rows={2} maxLength={CARD_NOTE_MAX} value={note} disabled={busy} onChange={(e) => draft.set({ ...draft.values, [NOTE]: e.target.value })} />
      </label>}
      {run && run.at !== payload.stage && <p className="fc-held">The run is no longer at this stage.</p>}
    </div>
  </InteractionCard>;
}

function ReportCard({ sessionId, suggestion, payload }: { sessionId: string; suggestion: Suggestion; payload: CardPayload }) {
  const [minimized, minimize] = useCardMinimized(`factory-card.${payload.runId}.${payload.stage}.${payload.revision}`);
  return <InteractionCard title={payload.title} compact className="workflow-ask factory-card"
    headerAction={<Signal text="Reported" waiting={false} />} context={[payload.workflow, payload.stageName].join(' · ')}
    minimized={minimized} onMinimize={minimize} minimizedStatus={{ title: payload.stageName, preview: payload.title }}
    onExit={() => void suggestionActions.dismiss(sessionId, suggestion.id)} acknowledge={() => void suggestionActions.dismiss(sessionId, suggestion.id)}>
    <div className="wa-body fc-body">
      {payload.summary && <p className="fc-summary">{payload.summary}</p>}
      <PlanLines payload={payload} />
      {!payload.complete && <p className="fc-held" role="status">{payload.withheld ?? payload.incomplete ?? 'What this card shows is incomplete.'}</p>}
      <CardBlocks blocks={payload.blocks} />
    </div>
  </InteractionCard>;
}

/** A decision card docked above the message box, answered through its suggestion with the revision it shows. */
function DockedDecision({ sessionId, suggestion, payload }: { sessionId: string; suggestion: Suggestion; payload: CardPayload }) {
  const submission = useCardSubmission(sessionId, 'suggestion', suggestion.id);
  const hasForm = (payload.form ?? []).length > 0;
  return <DecisionCardView payload={payload} compact busy={!!submission && !submission.sent}
    onDecide={(d, note, answers) => void suggestionActions.answer(sessionId, suggestion.id, d.id, undefined, undefined, note || undefined, { revision: payload.revision, ...(hasForm ? { answers } : {}) })}
    onExit={() => void suggestionActions.dismiss(sessionId, suggestion.id)} />;
}

/** A `factory-card` suggestion docked above the message box. */
export const FactoryCardView = memo(function FactoryCardView({ sessionId, suggestion }: { sessionId: string; suggestion: Suggestion }) {
  const payload = asCardPayload(suggestion.payload);
  if (!payload) return null;
  return payload.mode === 'decision'
    ? <DockedDecision sessionId={sessionId} suggestion={suggestion} payload={payload} />
    : <ReportCard sessionId={sessionId} suggestion={suggestion} payload={payload} />;
});
