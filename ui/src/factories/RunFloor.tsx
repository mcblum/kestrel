// A run’s current stage, decisions and recorded history.
import { useEffect, useState, type ReactNode } from 'react';
import { ArrowUpRight, Bot, CirclePause, CircleStop, Monitor } from 'lucide-react';
import { flowStatus } from '@kestrel/server/run-live';
import type { Run } from '@kestrel/agent-contract/shared/workflow-run';
import type { WorkflowSummary } from '@kestrel/server/workflows';
import { isBuiltInWorkflow, PR_CONTROL_REFUSAL } from '@kestrel/agent-contract/shared/pr-workflow-definition';
import { InteractionCard } from '../components/InteractionCard.tsx';
import { useCardMinimized } from '../cardMinimized.ts';
import { actions } from '../store.ts';
import { opener, openSession } from '../route.ts';
import { RunResult } from './RunResult.tsx';
import { RunArtifactsSection } from './RunArtifacts.tsx';
import { RunReportSection } from './runReview.tsx';
import { useAgent, useScopes } from './agentsData.ts';
import { usePushedArrivals } from './factoryData.ts';
import { Section, To } from './Floor.tsx';
import { askedByRun, canStopRun, isSessionOrigin, decisionLabel, needsYou, runStage, runStatus, sentRequests, type RunStatus } from './floorModel.ts';
import { RunMark } from './RunMarks.tsx';
import { RunTrace } from './RunTrace.tsx';
import { commandReport, endedInFailure, stageSessions } from './runTrace.ts';
import { runLine } from './workflowsData.ts';
import { runReference, runSpan } from './runWords.ts';
import { RunDecision } from './RunDecision.tsx';
import { useRunProject, useRunTitle } from './runTitles.ts';
import { useRemembered } from './remembered.ts';
import { answerGate, answerOptions, controlRun, isHere, useMachineHere, useMachineName, useRun, type RunControl } from './workflowPageData.ts';
import { asGatePayload, CONTINUE, gatePayloadOf, optionsPayloadOf } from '@kestrel/server/workflow-gates';
import { stageKind } from '@kestrel/agent-contract/shared/workflow';
import { AskCard, GateReceipt, PausedAskCard, RemoteAskCard, type HistoryToggle } from '../components/WorkflowAskCard.tsx';
import { DesignReview } from '../components/DesignReview.tsx';
import { DESIGN_KIND } from '@kestrel/agent-contract/shared/design-review';
import { rootOf } from '@kestrel/agent-contract/tree';
import { requestCardHome } from '@kestrel/server/request-cards';
import { VerifyReport } from '../components/VerifyReport.tsx';
import { DecisionCardView, CardBlocks } from '../components/FactoryCardView.tsx';
import { decisionPayloadOf, reportPayloadOf } from '@kestrel/agent-contract/shared/factory-card-payload';
import '../styles/factory-card-view.css';
import { hostTerms, type HostKind } from '@kestrel/agent-contract/shared/host-terms';
import { VERIFY_KIND } from '@kestrel/agent-contract/shared/verify-report';
import { useApp } from '../store.ts';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';
import { PAUSE_RUN } from '../cardCancels.ts';

/** The card a waiting run shows, by what it waits on. */
const CARD_LABEL: Partial<Record<RunStatus, string>> = { 'Agent question': 'Agent question', 'Design review': 'Design review', 'QA failure': 'QA failure', 'Gate': 'Gate' };

/** Stop, asked twice: the run ends where it is, on whichever computer runs it; a pull request workflow's card is cancelled. */
function StopButton({ run: w }: { run: Run }) {
  const [confirming, setConfirming] = useState(false);
  if (!canStopRun(w)) return null;
  return <button type="button" className="secondary-button small" onClick={() => { if (!confirming) return setConfirming(true); setConfirming(false); void controlRun(w.id, 'stop'); }}>{confirming ? 'Confirm stop' : 'Stop run'}</button>;
}

function Controls({ run: w }: { run: Run }) {
  const status = flowStatus(w);
  const run = (control: RunControl) => void controlRun(w.id, control);
  return <div className="run-controls">
    {status !== 'stopped' && status !== 'paused' && <button type="button" className="secondary-button small" onClick={() => run('pause')}>Pause</button>}
    <button type="button" className="secondary-button small" onClick={() => run('retry')}>Retry stage</button>
    <button type="button" className="secondary-button small" onClick={() => run('skip')}>Skip stage</button>
  </div>;
}

/**
 * A gate, or the options a run waits for, on the run's page: the card Design drew (WorkflowAskCard.tsx), answered here
 * through the run's routes; on another computer it says where to answer; paused at it, Resume; just answered, its receipt.
 */
function AskHere({ run: w, here, machine, history }: { run: Run; here: boolean; machine: string; history: HistoryToggle }) {
  const gateAt = w.at && w.def.stages[w.at] && stageKind(w.def.stages[w.at]!.does) === 'gate' ? w.at : null;
  // A card gate (docs/designs/factory-cards.md): its snapshot's card, answered with the revision it shows.
  const card = gateAt && w.def.stages[gateAt]!.card?.from && w.state === 'waiting' && !w.ask && !w.wait ? decisionPayloadOf(w, gateAt, Date.now()) : null;
  if (card) {
    if (!here) return <p className="note"><Monitor aria-hidden /> Open this run on {machine} to decide “{card.title}”.</p>;
    return <DecisionCardView payload={card} compact={false} busy={false}
      onDecide={(d, note, answers) => void answerGate(w.id, card.stage, d.id.replace(/^to:/, ''), card.form?.length ? answers : undefined, { revision: card.revision, ...(note ? { note } : {}) })}
      onExit={() => void controlRun(w.id, 'pause')} />;
  }
  const payload = w.startWait ? optionsPayloadOf(w) : gateAt && (w.state === 'waiting' || (w.state === 'paused' && w.paused?.from === 'waiting')) ? gatePayloadOf(w, gateAt) : null;
  const gate = payload ? asGatePayload(payload) : null;
  if (gate && w.state === 'waiting' && !w.ask && !w.wait) {
    if (!here) return <RemoteAskCard gate={gate} run={w} docked={false} machine={machine} history={history} />;
    return <AskCard gate={gate} run={w} docked={false}
      onAnswer={(button, answers) => void (gate.options ? answerOptions(w.id, answers) : answerGate(w.id, gate.stage, button === CONTINUE ? null : button.replace(/^to:/, ''), gate.form?.length ? answers : undefined))}
      onExit={() => void (gate.options ? controlRun(w.id, 'stop', { reason: 'Not started: you put away its options.' }) : controlRun(w.id, 'pause'))} />;
  }
  if (gate && w.state === 'paused' && here) return <PausedAskCard gate={gate} run={w} docked={false} onResume={() => void controlRun(w.id, 'resume')} />;
  // The receipt stays until the run has more to say than the answer: while its next stage is under way.
  const answered = w.history.at(-1);
  if (answered?.outcome === 'answered') return <GateReceipt run={w} step={answered} docked={false} history={history} />;
  return null;
}

/** A stage's question, answered here as the user's message to the stage's session. */
function QuestionCard({ run: w, session }: { run: Run; session: string }) {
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

/**
 * A design stage's card, drawn here as in the conversation it was raised in (the top of the lead's tree, the request
 * cards' one rule): the same card, read from that conversation's copy in the store, answered the same way. Until that
 * conversation is here, the card says where it is.
 */
function DesignHere({ run: w, designer, fallback }: { run: Run; designer: string; fallback: ReactNode }) {
  const home = useApp((s) => (s.workspace && w.lead ? rootOf(w.lead, s.workspace.links) : w.lead));
  useEffect(() => (home ? actions.watch(home) : undefined), [home]);
  const card = useApp((s) => (home ? s.live.get(home)?.messages.findLast((m) => m.suggestion?.kind === DESIGN_KIND && m.suggestion.payload.designerId === designer)?.suggestion : undefined)) as Suggestion | undefined;
  // The card itself stands on the page as the gate's does; only the pointer elsewhere sits under a heading.
  if (!home || !card) return <Section title="Waiting on you">{fallback}</Section>;
  return <DesignReview sessionId={home} suggestion={card} />;
}

/** A design or a QA failure: its card is the session's own; this says so and opens it there. */
function CardElsewhere({ run: w, session, label }: { run: Run; session: string; label: string }) {
  const ask = w.ask!;
  const stage = w.def.stages[ask.stage]?.name ?? ask.stage;
  const [minimized, minimize] = useCardMinimized(`factory.ask.${w.id}.${ask.at}`);
  return <InteractionCard title={ask.line} label={`${label} · ${stage}`} minimized={minimized} onMinimize={minimize}
    cancel={PAUSE_RUN} onExit={() => void controlRun(w.id, 'pause')}
    footer={<div className="interaction-card-actions"><button type="button" className="primary-button" {...opener((newTab) => openSession(session, newTab))}>Open its card<ArrowUpRight aria-hidden /></button></div>}>
    <p>{label === 'Design review' ? 'The design, with its screenshots, is on its card in the session that drew it.' : 'What was tried, and what failed, is on its card in the session that tried it.'}</p>
  </InteractionCard>;
}

function Waiting({ run: w, status, here }: { run: Run; status: RunStatus; here: boolean }) {
  if (!here || !needsYou(status)) return null;
  const session = w.ask?.session ?? null;
  if (status === 'Agent question' && session) return <Section title="Stage conversation"><QuestionCard run={w} session={session} /></Section>;
  if (status === 'Design review' && session) return <DesignHere run={w} designer={session} fallback={<CardElsewhere run={w} session={session} label={CARD_LABEL[status]!} />} />;
  return null;
}

function RunVerification({ run }: { run: Run }) {
  const home = useApp((s) => {
    if (!s.workspace || !run.lead) return run.lead;
    return requestCardHome(run.lead, s.workspace.links, s.workspace.workstreams,
      (id) => s.workspace!.sessions.some((session) => session.id === id));
  });
  useEffect(() => (home ? actions.watch(home) : undefined), [home]);
  const messages = useApp((s) => home ? s.live.get(home)?.messages : undefined);
  if (!home) return null;
  const stages = new Set(Object.values(run.stages).map((stage) => stage.session));
  const cards = messages?.flatMap(({ suggestion }) => suggestion?.kind === VERIFY_KIND &&
    stages.has(String(suggestion.payload.verifierId)) ? [<VerifyReport key={suggestion.id} sessionId={home} suggestion={suggestion} />] : []);
  if (cards?.length || run.ask?.kind !== 'verify') return cards;
  return <Section title="Waiting on you"><CardElsewhere run={run} session={home} label="QA failure" /></Section>;
}

/** What the run's stages reported on their cards this visit, drawn from the run's own record (docs/designs/factory-cards.md). */
function ReportedCards({ run }: { run: Run }) {
  const cards = Object.keys(run.def.stages).flatMap((stage) => {
    const payload = run.def.stages[stage]!.card && !run.def.stages[stage]!.card!.from ? reportPayloadOf(run, stage) : null;
    return payload ? [payload] : [];
  });
  if (cards.length === 0) return null;
  return <Section title="Reported cards" count={cards.length}>
    {cards.map((c) => <div key={c.stage} className="fc-reported">
      <h3>{c.title} <small>{c.stageName}</small></h3>
      {c.plan && <dl className="fc-fact fc-plan"><dt>{c.plan.label}</dt><dd>{c.plan.digest}</dd></dl>}
      {!c.complete && <p className="fc-held">{c.incomplete ?? 'What this card shows is incomplete.'}</p>}
      <CardBlocks blocks={c.blocks} />
    </div>)}
  </Section>;
}

/** The current stage stays visible even when history is folded. */
export function RunStageCard({ run: w, here }: { run: Run; here: boolean }) {
  const status = runStatus(w);
  const onCard = isBuiltInWorkflow(w.workflow.id);
  const { lead, requester, stage } = stageSessions(w);
  const session = requester || lead || stage;
  return <div className="run-outcome current-stage">
    <div role="status"><RunMark status={status} /><strong>{runStage(w)}</strong>
      {status !== 'Running' && <span>{status}</span>}
    </div>
    {session && <a role="link" tabIndex={0} {...opener(newTab => openSession(session, newTab))}>
      {requester ? 'Requesting session' : lead ? 'Lead session' : 'Stage session'} ↗
    </a>}
    {stage && stage !== session && <a role="link" tabIndex={0} {...opener(newTab => openSession(stage, newTab))}>Stage session ↗</a>}
    {here && !onCard && <Controls run={w} />}
    <StopButton run={w} />
  </div>;
}

/** Final outcome of a built-in run. */
function Outcome({ run: w, status }: { run: Run; status: RunStatus }) {
  const failed = endedInFailure(w);
  const stage = runStage(w);
  // Ended by a way that ends it as failed: over, with what its last stage said, as a finished run shows it.
  const over = status === 'Finished' || status === 'Failed';
  const head = over ? status : failed ? `Failed at ${stage}` : `${status} at ${stage}`;
  const command = commandReport(w);
  let text = runLine(w);
  if (command && status === 'Finished') text = '';
  if (command && failed && text.startsWith('The command of ') && text.endsWith('so the run stopped.')) {
    text = `The command exited with code ${command.code}. No retries remain.`;
  }
  return <div className="run-outcome" role="status">
    <RunMark status={status} failed={failed} />
    <div><strong>{head}</strong>{text && text !== head && text !== status && text !== stage && (over ? <RunResult text={text} /> : <div>{text}</div>)}</div>
  </div>;
}

export function RunFloor({ run: w, workflow, factory }: { run: Run; workflow: WorkflowSummary; factory: { id: string; builtIn: boolean } }) {
  const machineHere = useMachineHere();
  const elsewhere = useMachineName(w.machine);
  const here = isHere(w, machineHere);
  const status = runStatus(w);
  const onCard = isBuiltInWorkflow(w.workflow.id);
  const stageAt = w.at ? w.def.stages[w.at] : undefined;
  const agentId = stageAt && 'agent' in stageAt.does ? stageAt.does.agent : '';
  const agent = useAgent(agentId)?.def.name ?? (agentId ? 'Unknown agent' : null);
  const over = w.state === 'ended' || w.state === 'stopped';
  const askedBy = askedByRun(w);
  const request = w.input.text.trim();
  const [shown, show] = useRemembered(`run-history.${w.id}`, '1');
  const history = { shown: shown === '1', toggle: () => show(shown === '1' ? '0' : '1') };
  return <div className="reading">
    {!over ? <RunStageCard run={w} here={here} /> : onCard ? <Outcome run={w} status={status} /> : <RunReportSection run={w} />}
    {!over && onCard && (decisionLabel(w) ? <RunDecision key={w.id} run={w} detail /> : here && <p className="note">{PR_CONTROL_REFUSAL}</p>)}
    {!onCard && request && (w.input.kind === 'schedule' || request.length > 100 || request.includes('\n')) && <details className="run-request">
      <summary>Original request</summary>
      <blockquote>{request}</blockquote>
    </details>}
    <div className="decision run-links">
      {agent && <span title={agentId}><Bot aria-hidden /> {agent}</span>}
      <span className="end" />
      <To view={{ kind: 'factories', workflow: workflow.id }}>Workflow ↗</To>
      {w.input.chain && w.input.chain.run !== askedBy && !isSessionOrigin(w.input.chain.run) && <RunLink id={w.input.chain.run} words={(name) => `Started by ${name}`} />}
      {startedRuns(w).map((id) => <RunLink key={id} id={id} words={(name) => `Started ${name}`} />)}
      {askedBy && <RunLink id={askedBy} words={(name) => `Asked by ${name}`} />}
      {sentRequests(w).map((r) => <AskedLink key={r.arrival} {...r} />)}
      <RequestLink run={w} />
      {over && onCard && w.lead && <a role="link" tabIndex={0} {...opener((newTab) => openSession(w.lead!, newTab))}>Open session ↗</a>}
      {w.state !== 'ended' && !factory.builtIn && here && <To view={{ kind: 'factories', factory: factory.id, section: 'move', item: w.id }}>Move run</To>}
    </div>
    {here && !onCard && (w.state === 'stopped' || w.state === 'paused') && <div className="notice">{w.state === 'paused' ? <CirclePause aria-hidden /> : <CircleStop aria-hidden />}{w.state === 'paused' ? 'Paused.' : 'Stopped.'}{w.state === 'stopped' && <button type="button" className="secondary-button small" onClick={() => void controlRun(w.id, 'retry')}>Retry stage</button>}{w.state === 'paused' && <button type="button" className="secondary-button small" onClick={() => void controlRun(w.id, 'resume')}>Resume</button>}</div>}
    {!onCard && <div className="wa-region"><AskHere run={w} here={here} machine={elsewhere} history={history} /></div>}
    {!onCard && w.state === 'waiting' && w.wait && <p className="note">{w.wait.line}</p>}
    {w.notes?.map((note) => <p className="note" key={note.id}>From {note.fromTitle}: {note.text}</p>)}
    <Waiting run={w} status={status} here={here && !onCard} />
    {!onCard && <RunArtifactsSection run={w} />}
    {!onCard && <RunVerification run={w} />}
    {!onCard && <ReportedCards run={w} />}
    {history.shown && <RunTrace run={w} />}
  </div>;
}

function RequestLink({ run }: { run: Run }) {
  const lookup = useApp((s) => run.lead ? s.pullRequests.get(run.lead) : undefined);
  const { number, host } = (run.data.request ?? {}) as { number?: number; host?: HostKind };
  const request = lookup?.state === 'ready' ? lookup.value.pullRequests.find((pr) => pr.number === number) : undefined;
  return request ? <a href={request.url} target="_blank" rel="noreferrer">{hostTerms(host).long} #{request.number} ↗</a> : null;
}

/** The runs this run's workflow stages started (workflows/chain.ts keeps them under `data.chained`). */
const startedRuns = (w: Run): string[] => [...new Set(Object.values((w.data.chained ?? {}) as Record<string, string>))];

/** A link to another run of the account's: the one that started this, or one this started. */
function RunLink({ id, words }: { id: string; words: (name: string) => string }) {
  const other = useRun(id);
  if (!other) return null;
  return <To view={{ kind: 'factories', workflow: other.workflow.id, run: other.id }}>{words(other.workflow.name)} ↗</To>;
}

/**
 * A request this run sent to another factory (section 15, "A request to another factory"): the runs it became, or,
 * until the foreman routed it, the factory's page where its arrival is listed.
 */
function AskedLink({ arrival, factory, factoryName }: { arrival: string; factory: string; factoryName: string }) {
  const runs = usePushedArrivals().find((a) => a.id === arrival)?.runs ?? NO_IDS;
  if (runs.length > 0) return <>{runs.map((id) => <RunLink key={id} id={id} words={(name) => `Asked ${factoryName || 'a factory'}: ${name}`} />)}</>;
  return <To view={{ kind: 'factories', factory, section: 'runs' }}>Asked {factoryName || 'a factory'} ↗</To>;
}
const NO_IDS: readonly string[] = [];

/** The title and line of a run's page: its request, then project and request number, workflow and version, and when. */
export function useRunHeading(w: Run): { title: string; line: string } {
  const scopes = useScopes();
  const titleOf = useRunTitle();
  const local = useRunProject(w)?.name;
  const project = local ?? (w.project ? scopes.find((p) => p.projectId === w.project)?.name : undefined);
  const where = [project, runReference(w)].filter(Boolean).join(' ');
  return { title: titleOf(w), line: [where, `${w.workflow.name} v${w.workflow.version}`, runSpan(w)].filter(Boolean).join(' · ') };
}
