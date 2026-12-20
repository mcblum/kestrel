// What a run asks of the person, answered in the split of the visit it asks at (design/stage-split): a workflow gate (the
// card Design drew, or a plain gate's own answers), the options a run waits for, and a stage's own request: its session's
// approval card, the same ApprovalDecision a Needs you row answers, or a question answered as a message to that session.
import { useEffect } from 'react';
import type { Run } from '@kestrel/agent-contract/shared/workflow-run';
import { stageKind } from '@kestrel/agent-contract/shared/workflow';
import { asGatePayload, CONTINUE, gateButtons, gatePayloadOf, optionsPayloadOf } from '@kestrel/server/workflow-gates';
import { decisionPayloadOf } from '@kestrel/agent-contract/shared/factory-card-payload';
import { AskCard, GateReceipt, PausedAskCard } from '../components/WorkflowAskCard.tsx';
import { DecisionCardView } from '../components/FactoryCardView.tsx';
import { InteractionCard } from '../components/InteractionCard.tsx';
import { ApprovalDecision } from '../pages/ApprovalDecision.tsx';
import { useCardMinimized } from '../cardMinimized.ts';
import { PAUSE_RUN } from '../cardCancels.ts';
import { openCard } from '../waitingAsk.ts';
import { actions, useApp } from '../store.ts';
import { useRemembered } from './remembered.ts';
import { simpleGateOf } from './RunStatusCard.tsx';
import { answerGate, answerOptions, controlRun } from './workflowPageData.ts';
import '../styles/factory-card-view.css';
import '../styles/queue-attention.css';

/**
 * A gate, or the options a run waits for, on the run's page: the card Design drew (WorkflowAskCard.tsx), answered here
 * through the run's routes, which carry it to the computer that runs it; paused at it, Resume; just answered, its receipt.
 */
export function AskHere({ run: w }: { run: Run }) {
  const gateAt = w.at && w.def.stages[w.at] && stageKind(w.def.stages[w.at]!.does) === 'gate' ? w.at : null;
  // A card gate (docs/designs/factory-cards.md): its snapshot's card, answered with the revision it shows.
  const card = gateAt && w.def.stages[gateAt]!.card?.from && w.state === 'waiting' && !w.ask && !w.wait ? decisionPayloadOf(w, gateAt, Date.now()) : null;
  if (card) {
    return <DecisionCardView payload={card} compact={false} busy={false}
      onDecide={(d, note, answers) => void answerGate(w.id, card.stage, d.id.replace(/^to:/, ''), card.form?.length ? answers : undefined, { revision: card.revision, ...(note ? { note } : {}) })}
      onExit={() => void controlRun(w.id, 'pause')} />;
  }
  const payload = w.startWait ? optionsPayloadOf(w) : gateAt && (w.state === 'waiting' || (w.state === 'paused' && w.paused?.from === 'waiting')) ? gatePayloadOf(w, gateAt) : null;
  const gate = payload ? asGatePayload(payload) : null;
  if (gate && w.state === 'waiting' && !w.ask && !w.wait) {
    return <AskCard gate={gate} run={w} docked={false}
      onAnswer={(button, answers) => void (gate.options ? answerOptions(w.id, answers) : answerGate(w.id, gate.stage, button === CONTINUE ? null : button.replace(/^to:/, ''), gate.form?.length ? answers : undefined))}
      onExit={() => void (gate.options ? controlRun(w.id, 'stop', { reason: 'Not started: you put away its options.' }) : controlRun(w.id, 'pause'))} />;
  }
  if (gate && w.state === 'paused') return <PausedAskCard gate={gate} run={w} docked={false} onResume={() => void controlRun(w.id, 'resume')} />;
  // The receipt stays until the run has more to say than the answer: while its next stage is under way.
  const answered = w.history.at(-1);
  if (answered?.outcome === 'answered') return <GateReceipt run={w} step={answered} docked={false} />;
  return null;
}

/** A stage's question, answered here as the user's message to the stage's session. */
export function QuestionCard({ run: w, session }: { run: Run; session: string }) {
  const ask = w.ask!;
  const stage = w.def.stages[ask.stage]?.name ?? ask.stage;
  const [minimized, minimize] = useCardMinimized(`factory.ask.${w.id}.${ask.at}`);
  const [text, setText] = useRemembered(`ask.${w.id}.${ask.at}`, '');
  const send = async () => { if (await actions.reply(session, text.trim())) setText(''); };
  return <InteractionCard title={ask.line} label={`Agent question · ${stage}`} minimized={minimized} onMinimize={minimize}
    cancel={PAUSE_RUN} onExit={() => void controlRun(w.id, 'pause')}
    footer={<div className="interaction-card-actions"><button type="button" className="primary-button" disabled={!text.trim()} onClick={() => void send()}>Answer and continue</button></div>}>
    <label>Your answer<textarea value={text} rows={2} onChange={(e) => setText(e.target.value)} placeholder="Reply to the agent…" /></label>
  </InteractionCard>;
}

/** A plain gate's question and its own answers (no form, card or options), the gate's way on given emphasis. */
export function GateAnswers({ run }: { run: Run }) {
  const gate = simpleGateOf(run);
  if (!gate) return null;
  const buttons = [...gateButtons(gate)].sort((a, b) => Number(!!a.primary) - Number(!!b.primary));
  return <div className="stage-split-gate">
    <p>{gate.question}</p>
    <div className="stage-split-answers">{buttons.map((b) => <button type="button" key={b.id} className={b.primary ? 'primary-button small' : 'secondary-button small'}
      onClick={() => void answerGate(run.id, gate.stage, b.id === CONTINUE ? null : b.id.replace(/^to:/, ''))}>{b.label}</button>)}</div>
  </div>;
}

/**
 * What a stage's own session waits on: its approval (a command, an edit) with the card's own choices, answered as the
 * conversation's card is; any other ask (a question, a plan) as the user's message to that session.
 */
export function StageRequest({ run, session }: { run: Run; session: string }) {
  const fetched = useApp((s) => s.details.get(session));
  const live = useApp((s) => s.live.get(session)?.messages);
  useEffect(() => void actions.loadDetail(session), [session, run.ask?.at]);
  useEffect(() => actions.watch(session), [session]);
  const card = openCard(fetched?.messages, live);
  if (card?.kind === 'approval' && !card.markdown) return <div className="stage-split-request"><ApprovalDecision sessionId={session} card={card} /></div>;
  return <QuestionCard run={run} session={session} />;
}
