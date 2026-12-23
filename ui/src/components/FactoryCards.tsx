// The Factories cards Design drew (design/factory-cards/): a lesson an agent recorded (`lesson`, agent-book/lesson-kind.ts)
// and a proposed agent or version of its instructions (`agent-proposal`, agent-book/propose.ts). The lesson leads with
// the sentence to keep and names its agent, with what taught it right below; the proposal leads with the changes, the
// whole proposed text a click away, and the lessons folded into it. Long changes scroll apart from the buttons. Each
// answers through its suggestion's own buttons, secondary first and the affirmative primary last; red and the one Cancel are
// its kind's "not now".
import { memo, useMemo, useState } from 'react';
import { parseDiff } from 'react-diff-view';
import { isCancelButton, type Suggestion } from '@kestrel/agent-contract/core';
import { LESSON_FROM_LABEL, type AgentLesson, type AgentRunner } from '@kestrel/agent-contract/factories';
import { ANSWER_BUTTON, asQuestionPayload, choiceButton, START_PROPOSED_BUTTON } from '@kestrel/factories';
import { useCardSubmission } from '../store.ts';
import { suggestionActions } from '../suggestionsApi.ts';
import { runnerWords } from '../factories/runners.ts';
import { useAgent } from '../factories/agentsData.ts';
import { ProposalFlow } from '../factories/ProposalFlow.tsx';
import '../factories/factory-flow.css';
import { useModelNames } from './controls/useModelChoice.ts';
import { InteractionCard } from './InteractionCard.tsx';
import '../styles/factory-cards.css';
import { DECLINE_ARRIVAL, suggestionCancel } from '../cardCancels.ts';

type Props = { sessionId: string; suggestion: Suggestion };

/** The card's buttons, secondary first and the primary last, answering through the suggestion. */
function Footer({ sessionId, suggestion }: Props) {
  const submission = useCardSubmission(sessionId, 'suggestion', suggestion.id);
  const busy = !!submission && !submission.sent;
  // The kind's "not now" is the card's one Cancel (`cancel`), not a button of the row.
  const buttons = suggestion.buttons.filter((b) => !isCancelButton(suggestion, b)).sort((a, b) => Number(!!a.primary) - Number(!!b.primary));
  return (
    <div className="interaction-card-actions">
      {buttons.map((b) => (
        <button type="button" key={b.id} className={b.primary ? 'primary-button' : 'secondary-button'} disabled={busy} onClick={() => void suggestionActions.answer(sessionId, suggestion.id, b.id)}>
          {b.label}
        </button>
      ))}
    </div>
  );
}

/** A lesson to keep: the sentence as the heading, its agent in the label, where it would go in one line, what taught it quoted below. */
export const LessonCard = memo(function LessonCard({ sessionId, suggestion }: Props) {
  const p = suggestion.payload as { agent?: string; text?: string; from?: AgentLesson['from']; whereText?: string };
  const from = p.from;
  return (
    <InteractionCard title={p.text ?? suggestion.title} label={`Proposed lesson · ${p.agent ?? 'an agent'}`} cancel={suggestionCancel(suggestion.kind)}
      onExit={() => void suggestionActions.dismiss(sessionId, suggestion.id)} footer={<Footer sessionId={sessionId} suggestion={suggestion} />}>
      {p.whereText && <p className="factory-why">{p.whereText}</p>}
      {from && (
        <div className="factory-quote">
          <small>{LESSON_FROM_LABEL[from.kind]}</small>
          {from.note && <p>{from.note}</p>}
        </div>
      )}
    </InteractionCard>
  );
});

interface ProposalPayload {
  proposal: { agentId: string | null; name: string; roleName: string; scopeName: string; factory?: string | null; runner?: AgentRunner | null; notesPath?: string; notesExists?: boolean | null; text: string; folded: string[]; base: number | null; version: number; why: string };
  diff?: string;
}

/** The changed lines of a unified diff, in order: what the card draws with − and +. */
type Changed = { kind: 'add' | 'remove'; text: string };
function changesOf(diff: string): Changed[] {
  return parseDiff(diff).flatMap((f) => f.hunks.flatMap((h) => h.changes.flatMap((c): Changed[] => (c.type === 'insert' ? [{ kind: 'add', text: c.content }] : c.type === 'delete' ? [{ kind: 'remove', text: c.content }] : []))));
}

/** A proposed agent, or a new version of an agent's instructions. */
export const ProposalCard = memo(function ProposalCard({ sessionId, suggestion }: Props) {
  const { proposal: p, diff } = suggestion.payload as unknown as ProposalPayload;
  const isNew = !p.agentId;
  const nameOf = useModelNames();
  const agent = useAgent(p.agentId ?? '');
  const [full, setFull] = useState(false);
  const changes = useMemo(() => (diff ? changesOf(diff) : []), [diff]);
  const whole = isNew || full || changes.length === 0;
  const lines = whole ? p.text.split('\n').filter((l) => l.trim() !== '') : changes;
  const folded = p.folded.map((key) => agent?.lessons.find((l) => l.key === key)?.text).filter((t): t is string => !!t);
  return (
    <InteractionCard title={isNew ? `Create ${p.name}?` : `Revise ${p.name}’s instructions?`} label={`Agent proposal · ${p.scopeName || p.name}`} cancel={suggestionCancel(suggestion.kind)}
      onExit={() => void suggestionActions.dismiss(sessionId, suggestion.id)} footer={<Footer sessionId={sessionId} suggestion={suggestion} />}>
      <div className="factory-meta">{isNew ? `${p.roleName} role · ${p.scopeName}` : `Version ${p.base ?? p.version - 1} → Version ${p.version} · ${p.roleName} role`}</div>
      {isNew && p.runner && <p className="factory-meta">Runner · {'preset' in p.runner ? p.runner.preset : runnerWords(p.runner, nameOf)}</p>}
      {isNew && p.notesPath && <p className="factory-meta">Repository notes · <code>{p.notesPath}</code> · {p.notesExists === true ? 'Found in repository' : p.notesExists === false ? 'No notes file yet' : 'File status unavailable'}</p>}
      {p.why && <p className="factory-why">{p.why}</p>}
      <div className="factory-diffhead">
        <b>{whole ? 'Proposed instructions' : 'Changes to instructions'}</b>
        {!isNew && changes.length > 0 && <button type="button" className="secondary-button" onClick={() => setFull(!full)}>{full ? 'Show changes' : 'Read full text'}</button>}
      </div>
      <div className="factory-diff" tabIndex={0} role="group" aria-label={whole ? 'Proposed instructions' : 'Changes to instructions'}>
        {lines.map((line, i) => typeof line === 'string'
          ? <div key={i}><span /> {line}</div>
          : <div key={i} className={line.kind}><span>{line.kind === 'add' ? '+' : '−'}</span>{line.text}</div>)}
      </div>
      {folded.length > 0 && (
        <details className="factory-lessons" open>
          <summary>{folded.length} {folded.length === 1 ? 'lesson' : 'lessons'} folded into this version</summary>
          <ul>{folded.map((t) => <li key={t}>{t}</li>)}</ul>
        </details>
      )}
    </InteractionCard>
  );
});

interface WorkflowProposalPayload {
  proposal: { workflowId: string | null; name: string; text: string; base: number | null; version: number; why: string };
  diff?: string;
}

/** "Runs the scripts triage.sh, rules.json · No run can change them": what saving it holds (kestrel-artifacts.md, section 8). */
function scriptsOf(text: string): string {
  try {
    const stages = (JSON.parse(text) as { stages?: Record<string, { artifacts?: unknown }> }).stages ?? {};
    const names = [...new Set(Object.values(stages).flatMap((s) => (Array.isArray(s.artifacts) ? s.artifacts.filter((n): n is string => typeof n === 'string') : [])))];
    return names.length ? `Runs ${names.length === 1 ? 'the script' : 'the scripts'} ${names.join(', ')} · No run can change ${names.length === 1 ? 'it' : 'them'}` : '';
  } catch {
    return '';
  }
}

/** A proposed workflow, or a new version of one (`factory-proposal`, server workflows/tools.ts): its changes, or the whole definition, and the flow as it would be drawn. */
export const WorkflowProposalCard = memo(function WorkflowProposalCard({ sessionId, suggestion }: Props) {
  const { proposal: p, diff } = suggestion.payload as unknown as WorkflowProposalPayload;
  const isNew = !p.workflowId;
  const [full, setFull] = useState(false);
  const changes = useMemo(() => (diff ? changesOf(diff) : []), [diff]);
  const whole = isNew || full || changes.length === 0;
  const lines = whole ? p.text.split('\n') : changes;
  const scripts = useMemo(() => scriptsOf(p.text), [p.text]);
  return (
    <InteractionCard title={suggestion.title} label={`Workflow proposal · ${p.name}`} cancel={suggestionCancel(suggestion.kind)}
      onExit={() => void suggestionActions.dismiss(sessionId, suggestion.id)} footer={<Footer sessionId={sessionId} suggestion={suggestion} />}>
      <div className="factory-meta">{isNew ? 'Version 1' : `Version ${p.base ?? p.version - 1} → Version ${p.version}`}</div>
      {scripts && <p className="factory-meta">{scripts}</p>}
      {p.why && <p className="factory-why">{p.why}</p>}
      <div className="factory-diffhead">
        <b>{whole ? 'Proposed definition' : 'Changes to the definition'}</b>
        {!isNew && changes.length > 0 && <button type="button" className="secondary-button" onClick={() => setFull(!full)}>{full ? 'Show changes' : 'Read full definition'}</button>}
      </div>
      <div className="factory-diff" tabIndex={0} role="group" aria-label={whole ? 'Proposed definition' : 'Changes to the definition'}>
        {lines.map((line, i) => typeof line === 'string'
          ? <div key={i}><span /> {line}</div>
          : <div key={i} className={line.kind}><span>{line.kind === 'add' ? '+' : '−'}</span>{line.text}</div>)}
      </div>
      <div className="factory-diffhead"><b>Proposed flow</b></div>
      <ProposalFlow text={p.text} workflowId={p.workflowId} />
    </InteractionCard>
  );
});

/**
 * The foreman's question (`foreman-question`, server factories/foreman-kind.ts), as Design drew it
 * (design/factories-studio/19-foreman-question): the question, what arrived, a project and a workflow of the factory to
 * choose, and room to answer the foreman instead. Cancel this request (declining it) is the red × and the one Cancel; Route request is the
 * primary, or Send to the foreman once something is typed.
 */
export const ForemanQuestionCard = memo(function ForemanQuestionCard({ sessionId, suggestion }: Props) {
  const p = asQuestionPayload(suggestion.payload);
  const submission = useCardSubmission(sessionId, 'suggestion', suggestion.id);
  const busy = !!submission && !submission.sent;
  const first = p?.proposed?.[0] ?? p?.choices[0];
  const [chosen, choose] = useState({ project: first?.project ?? '', workflow: first?.workflow ?? '' });
  const [answer, setAnswer] = useState('');
  if (!p) return null;
  const { project, workflow } = chosen;
  const projects = p.projects.filter((pr) => p.choices.some((c) => c.project === pr.key));
  const workflows = p.choices.filter((c) => c.project === project);
  const setProject = (key: string) => choose({ project: key, workflow: p.choices.find((c) => c.project === key)?.workflow ?? '' });
  const setWorkflow = (id: string) => choose({ project, workflow: id });
  const pair = p.choices.findIndex((c) => c.project === project && c.workflow === workflow);
  const answerBy = (button: string, text?: string) => void suggestionActions.answer(sessionId, suggestion.id, button, undefined, undefined, text);
  const typed = answer.trim();
  const proposedMany = (p.proposed?.length ?? 0) > 1;
  return (
    <InteractionCard title={p.question} label={`${p.factoryName} foreman`} cancel={DECLINE_ARRIVAL}
      onExit={() => void suggestionActions.dismiss(sessionId, suggestion.id)}
      footer={
        <div className="interaction-card-actions">
          {proposedMany && !typed && <button type="button" className="secondary-button" disabled={busy} onClick={() => answerBy(START_PROPOSED_BUTTON)}>Start as proposed</button>}
          {typed
            ? <button type="button" className="primary-button" disabled={busy} onClick={() => answerBy(ANSWER_BUTTON, typed)}>Send to the foreman</button>
            : <button type="button" className="primary-button" disabled={busy || pair < 0} onClick={() => answerBy(choiceButton(pair))}>Route request</button>}
        </div>
      }>
      <div className="factory-quote">
        <small>From {p.from}</small>
        <p>{p.firstLines}</p>
      </div>
      {p.choices.length > 0 && (
        <div className="foreman-choices">
          <label>
            <span>Project</span>
            <select className="form-control" value={project} disabled={busy} onChange={(e) => setProject(e.target.value)}>
              {projects.map((pr) => <option key={pr.key} value={pr.key}>{pr.name}</option>)}
            </select>
          </label>
          <label>
            <span>Workflow</span>
            <select className="form-control" value={workflow} disabled={busy} onChange={(e) => setWorkflow(e.target.value)}>
              {workflows.map((w) => <option key={w.workflow} value={w.workflow}>{w.workflowName}</option>)}
            </select>
          </label>
        </div>
      )}
      <label className="foreman-answer">
        <span>Or answer the foreman</span>
        <textarea className="form-control" rows={2} value={answer} disabled={busy} onChange={(e) => setAnswer(e.target.value)} />
      </label>
    </InteractionCard>
  );
});



// The workflow gate card is WorkflowAskCard.tsx, as Design drew it (design/workflow-inputs).
export { WorkflowGateCard } from './WorkflowAskCard.tsx';
